import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { paddedDate } from '../../core/time/fields.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { AGENCY_READ, comparable, tipsaStatus } from './status.js';

const PROVIDER = 'TIPSA';
const DETAIL_ORIGIN = 'https://dinapaqweb.tipsa-dinapaq.com';
const DETAIL_PATH = '/dinapaqweb/detalle_envio.php';
const SERVICE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;
/** TIPSA's five digits for the recipient's postcode, by country: Portugal's four stand behind a 6, above Spain's last province. */
const POSTCODES: readonly (readonly [string, RegExp])[] = [['ES', /^(?:0[1-9]|[1-4]\d|5[0-2])\d{3}$/], ['PT', /^6[1-9]\d{3}$/]];
/** The country of a postcode as TIPSA writes it, and the postcode as that country does. */
function postcodeOf(written: string): { country?: string; postcode: string } {
  const country = POSTCODES.find(([, shape]) => shape.test(written))?.[0];
  return { ...(country ? { country } : {}), postcode: country === 'PT' ? written.slice(1) : written };
}
const MAX_ROWS = 500;
export const TIPSA_ZONE = 'Europe/Madrid';
// A hub read names its hub: "LECTURA EN HUB BAILEN".
const HUB_READ = /^LECTURA EN HUB ([A-Z][A-Z .'-]{0,40})$/;
// TIPSA's central agency, whose town the Madrid hub's reads carry.
const CENTRAL_TOWN = 'SAN FERNANDO DE HENARES';
// A hub whose name in a read is not its town's whole name.
const HUB_TOWNS = new Map([['BARBERA', 'BARBERA DEL VALLES']]);
// The day of an instant on TIPSA's clock, which dates a round and the agency's reads during it.
const MADRID_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: TIPSA_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

// The headings the page's label and value pairs stand under. The recipient's postcode and the agency's share one label.
const SECTIONS = ['DATOS GENERALES', 'AGENCIA DESTINO', 'DETALLES DEL ENVÍO', 'DATOS DE LA ENTREGA'];

/**
 * A row's place: its POBLACIÓN, the town of the agency that recorded it. Reads
 * of hubs other than Madrid's, Bailén's and Barberà del Vallès's among them,
 * can carry the central agency's town, hundreds of kilometres from the hub;
 * such a read is placed at the hub its wording names.
 */
function rowPlace(description: string, place: string): string {
  const hub = HUB_READ.exec(comparable(description))?.[1];
  if (!hub || hub === 'MADRID' || comparable(place) !== CENTRAL_TOWN) return place;
  return HUB_TOWNS.get(hub) ?? hub;
}

/** The 22-digit reference: charge agency, origin agency and waybill, six, six and ten digits. */
export function normalizeTipsaNumber(raw: string): string {
  if (raw.length > 64) throw new InvalidInputError(PROVIDER, 'TIPSA tracking number is too long');
  const number = raw.replace(/[\s.-]/g, '');
  if (/^\d{22}$/.test(number)) return number;
  throw new InvalidInputError(PROVIDER, 'TIPSA requires the full 22-digit reference');
}

/**
 * The shipment page a lookup redirects to. Only TIPSA's own detail page with
 * a service id and a `dd/MM/yy` date is followed.
 */
export function tipsaDetailUrl(location: string): string {
  let url: URL;
  try { url = new URL(location); } catch { throw new SchemaError(PROVIDER, 'TIPSA shipment page address is invalid'); }
  const keys = [...url.searchParams.keys()];
  if (url.origin !== DETAIL_ORIGIN || url.pathname.toLowerCase() !== DETAIL_PATH || url.username || url.password || url.hash
    || keys.length !== 2 || !keys.includes('servicio') || !keys.includes('fecha')
    || !SERVICE.test(url.searchParams.get('servicio')!) || !/^\d{2}\/\d{2}\/\d{2}$/.test(paddedDate(url.searchParams.get('fecha')!))) {
    throw new SchemaError(PROVIDER, 'TIPSA shipment page address changed');
  }
  return url.toString();
}

/**
 * Whether a lookup that did not redirect is TIPSA's answer for a reference it
 * cannot locate: a page that refreshes to its "envío no localizado" page.
 */
export function tipsaLookupNotFound(html: string): boolean {
  return /<meta\s+http-equiv=["']refresh["']\s+content=["']\s*\d+\s*;\s*URL=error_env\.html["']/i.test(html);
}

// How soon after the counter's reads the delivery comes when the recipient collects the parcel at the agency.
const COUNTER_MS = 10 * 60_000;

/** Whether a delivery follows the row within the counter's minutes, with no other stage between. */
function handedOut(events: readonly (CarrierEvent & { time: string })[], row: CarrierEvent & { time: string }): boolean {
  const newer = events.slice(0, events.indexOf(row)).reverse();
  const outcome = newer.find((event) => event.stage && comparable(event.description!) !== 'REPARTO' && !AGENCY_READ.test(comparable(event.description!)));
  return outcome?.stage === 'delivered' && Date.parse(outcome.time) - Date.parse(row.time) <= COUNTER_MS;
}

/**
 * The history table of TIPSA's shipment page, with the sender, recipient and
 * weight of its general data, its remark for the courier, and who took the parcel
 * and the note of its delivery data. The destination agency is where a parcel waits for its
 * recipient. The clock is Madrid's for every agency, Portuguese ones included.
 * The references are not read.
 */
export function parseTipsaDetail(html: string, raw: string): CarrierResult {
  const number = normalizeTipsaNumber(raw);
  if (/<title>\s*Just a moment|cf-chl-|challenge-platform|Attention Required! \| Cloudflare/i.test(html)) {
    throw new ChallengeError(PROVIDER, 'TIPSA returned a browser challenge');
  }
  const $ = load(html);
  const value = (selector: string) => clean($(selector).attr('value'), 32);
  const parts = value('#CodAgeCargo') + value('#CodAgeOri') + value('#Albaran');
  if (value('#envio-localizado') !== number || parts !== number) {
    throw new SchemaError(PROVIDER, 'TIPSA page does not identify the requested shipment');
  }
  const tables = $('table').filter((_, table) => $(table).find('thead th').map((__, th) => clean($(th).text(), 32)).get()
    .join('|') === 'FECHA/HORA|ESTADO|POBLACIÓN');
  if (tables.length !== 1) throw new SchemaError(PROVIDER, 'TIPSA shipment history is missing');
  const rows = tables.find('tbody > tr');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'TIPSA returned too many history rows');

  const events: (CarrierEvent & { time: string })[] = [];
  const seen = new Set<string>();
  rows.each((_, row) => {
    const cells = $(row).children('td');
    if (cells.length !== 3) throw new SchemaError(PROVIDER, 'TIPSA history row changed');
    // Each cell repeats its text in a tooltip span, which is skipped.
    const cellText = (index: number) => {
      const cell = cells.eq(index);
      const spans = cell.children('span').not('.mdl-tooltip');
      return clean((spans.length ? spans : cell).first().text(), 160);
    };
    const time = zonedTime(cellText(0), 'dd/MM/yy HH:mm', TIPSA_ZONE);
    const description = cellText(1);
    if (!time || !description) throw new SchemaError(PROVIDER, 'TIPSA history row has no time or status');
    const location = rowPlace(description, cellText(2));
    const key = JSON.stringify([time.iso, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const stage = tipsaStatus(description)?.stage;
    events.push({ time: time.iso, description, ...(location ? { location } : {}), ...(stage ? { stage } : {}) });
  });
  if (!events.length) throw new IndeterminateError(PROVIDER, 'TIPSA shipment history is empty');
  // The page's data comes in label and value pairs under headings. Names and streets are
  // often masked with asterisks, and stay as the page shows them.
  const pairs = new Map<string, string[]>();
  let section = '';
  $('span, div.color-accent').each((_, cell) => {
    const text = clean($(cell).text(), 40);
    if (cell.tagName === 'span') section = SECTIONS.includes(text) ? text : section;
    else pairs.set(`${section}|${text}`, [...pairs.get(`${section}|${text}`) ?? [], clean($(cell).next('div:not(.color-accent)').text(), 160)]);
  });
  const field = (heading: string, label: string) => {
    const values = pairs.get(`${heading}|${label}`) ?? [];
    return values.length === 1 && /[\p{L}\d]/u.test(values[0]!) ? values[0]! : '';
  };
  const general = (label: string) => field('DATOS GENERALES', label);
  const agency = (label: string) => field('AGENCIA DESTINO', label);
  const lines = (street: string, written: string, town: string) => [street, [postcodeOf(written).postcode, town].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const sender = general('Remitente');
  const kilos = general('Kilos');
  const receiver = general('Destinatario');
  const postcode = general('Código postal');
  const address = lines(general('Dirección Destino'), postcode, general('Población Destino'));
  const destination = postcodeOf(postcode).country;
  const weight = /^\d{1,6}(?:[.,]\d{1,3})?$/.test(kilos) ? Number(kilos.replace(',', '.')) : 0;
  // Newest first, as the page lists them; rows of one minute keep the page's order.
  events.sort((left, right) => Date.parse(right.time) - Date.parse(left.time));
  // An agency read after the round (REPARTO), on its day and before its outcome, is part of the
  // round: the van's loading at its minute or later, out for delivery rather than back in transit.
  // It keeps the round's stage as a notice (`stage_source` none); the wording's own stage stays transit.
  const loading = new Set<CarrierEvent>();
  let round: string | undefined;
  for (const event of [...events].reverse()) {
    const day = MADRID_DAY.format(new Date(event.time));
    const key = comparable(event.description!);
    if (key === 'REPARTO') round = day;
    else if (round !== undefined && AGENCY_READ.test(key) && day === round) {
      Object.assign(event, { stage: 'out_for_delivery', stage_source: 'none' });
      loading.add(event);
    } else round = undefined;
  }
  // Collected at the agency: after the parcel waits there, the agency's read and a REPARTO minutes before ENTREGADO are
  // the counter handing it out, not a round. They keep the wait's stage.
  let waiting = false;
  for (const older of [...events].reverse()) {
    const key = comparable(older.description!);
    if (older.stage === 'ready_for_pickup') waiting = true;
    else if (waiting && (key === 'REPARTO' || AGENCY_READ.test(key)) && handedOut(events, older)) {
      Object.assign(older, { stage: 'ready_for_pickup', stage_source: 'none' });
      loading.delete(older);
    } else if (older.stage) waiting = false;
  }
  const newest = events[0]!;
  const current = tipsaStatus(loading.has(newest) ? 'REPARTO' : newest.description!);
  // The delivery data is the newest delivery's: who took the parcel, and the note it was recorded with.
  const delivery = current?.stage === 'delivered' ? events.find((event) => comparable(event.description!) === 'ENTREGADO') : undefined;
  const signedBy = delivery ? field('DATOS DE LA ENTREGA', 'Receptor') : '';
  const said = delivery ? field('DATOS DE LA ENTREGA', 'Observaciones') : '';
  const left = /\p{L}/u.test(said) && comparable(said) !== 'ENTREGADO' ? said : '';
  if (delivery && left) delivery.description = `${delivery.description} (${left})`;
  // The remark the parcel was sent with is for the courier. One with a telephone number would give the recipient's.
  const remark = general('Observaciones');
  const note = left || (/\p{L}/u.test(remark) && !/(?:\d[ .-]?){9}/.test(remark) ? remark : '');
  // The destination agency holds a parcel its recipient collects. TIPSA names it by its number in the town, "EJEMPLO 01".
  const held = current?.stage === 'ready_for_pickup' || (current?.stage === 'delivered' && lastMovement(events) === 'ready_for_pickup');
  const name = held ? agency('Nombre') : '';
  const point = name ? [/\bTIPSA\b/i.test(name) ? name : `TIPSA ${name}`,
    lines(agency('Dirección'), agency('Código postal'), agency('Población'))].filter(Boolean).join('\n') : '';
  return {
    status: current?.status ?? 'unknown',
    ...(current ? { current_stage: current.stage } : {}),
    last_status_text: newest.description,
    last_update: newest.time,
    expected_delivery: null,
    timezone: TIPSA_ZONE,
    ...(sender && !sender.includes('*') ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(delivery ? { delivered_at: delivery.time } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(weight > 0 && weight <= 100_000 ? { weight_kg: weight } : {}),
    events,
  };
}
