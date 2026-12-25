import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult, type EventPoint } from '../../core/result/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, firstOccurrence, regionHasTown, townKey } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { classifyMrwStatus, MRW_NEUTRAL_STATUS } from './status.js';

const ORIGIN = 'https://www.mrw.es';
const SUMMARY_HEADERS = 'Número de albarán|Fecha|Hora|Estado envío|Histórico de envío';
const HISTORY_HEADERS = 'Fecha|Hora|Estado envío|Ubicación';

export function normalizeMrwNumber(raw: string): string {
  if (raw.length > 48) throw new InvalidInputError('MRW', 'MRW tracking number is too long');
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (/^(?:\d{12}|\d{5}[A-Z]\d{6})$/.test(number)) return number;
  throw new InvalidInputError('MRW', 'MRW requires a complete 12-character tracking number');
}

export interface MrwSummary {
  number: string;
  status: string;
  date: string;
  hour: string;
  historyUrl: string;
}

export function parseMrwBootstrap(html: string): void {
  const $ = load(html);
  const form = $('form#seguimiento_envios');
  if (form.length !== 1 || form.attr('action') !== 'validar-envio.asp'
    || form.find('input[name="mrw-finder-follow-code"]').length !== 1) {
    throw new SchemaError('MRW', 'Anonymous tracking form changed');
  }
}

export function parseMrwSummary(html: string, raw: string): MrwSummary {
  const number = normalizeMrwNumber(raw);
  const $ = load(html);
  const tables = $('#seguimientoEnvio table.zebra');
  if (!tables.length) {
    // The anonymous portal echoes even synthetic unknown references and does
    // not distinguish them from shipments outside its lookup range: either way
    // it holds no history for the number, which is not proof it never existed.
    throw new NoHistoryError('MRW', 'MRW returned no identifiable shipment');
  }
  if (tables.length !== 1 || tables.find('thead th').map((_, el) => clean($(el).text(), 64)).get().join('|') !== SUMMARY_HEADERS) {
    throw new SchemaError('MRW', 'Summary table changed');
  }
  const rows = tables.find('tbody tr');
  if (rows.length !== 1) throw new IndeterminateError('MRW', 'MRW returned an ambiguous shipment group');
  const cells = rows.first().children('td');
  if (cells.length !== 5 || clean(cells.eq(0).text(), 48) !== number) {
    throw new SchemaError('MRW', 'Summary does not identify the requested shipment');
  }
  const status = clean(cells.eq(3).text(), 200);
  const date = clean(cells.eq(1).text(), 32);
  // The summary writes "1:59" where the history writes "01:59".
  const hour = paddedDate(clean(cells.eq(2).text(), 16));
  if (!status || status.length > 160) throw new SchemaError('MRW', 'Summary has no bounded status');
  const button = cells.eq(4).find('button[title="Consultar histórico"]');
  const relative = /^javascript:location\.href='([^'\r\n]{1,300})'$/.exec(button.attr('onclick') ?? '')?.[1];
  let url: URL;
  try { url = new URL(relative ?? '', `${ORIGIN}/seguimiento/`); }
  catch { throw new SchemaError('MRW', 'History link is invalid'); }
  if (button.length !== 1 || !relative || url.origin !== ORIGIN || url.pathname !== '/seguimiento/envio-historico.asp'
    || url.searchParams.get('envio') !== number || url.searchParams.get('Inter') !== 'false'
    || [...url.searchParams.keys()].sort().join('|') !== 'Inter|envio') {
    throw new SchemaError('MRW', 'History link does not bind the requested shipment');
  }
  return { number, status, date, hour, historyUrl: url.toString() };
}

function buildLocalDate(rawDate: string, rawHour: string): { local_time?: string; provider_time_text?: string } {
  const date = clean(rawDate, 32);
  const hour = clean(rawHour, 16);
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(paddedDate(date));
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hour);
  if (match && clock) {
    const day = calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
    if (day) return { local_time: `${day}T${clock[1]}:${clock[2]}:00` };
  }
  const text = clean(`${date} ${hour}`, 64);
  return text ? { provider_time_text: text } : {};
}

/** A row's day and minute in an order strings sort by, or empty when unreadable. */
function sortableClock(row: { date: string; hour: string }): string {
  return buildLocalDate(row.date, row.hour).local_time ?? '';
}

function officeLabel(value: string): string {
  const text = clean(value, 80);
  // Hubs carry their kind in brackets, such as "(Plataforma)".
  return /^(?:\d{5}|\d{4}-\d{3})\s+[\p{L} .'-]{2,70}(?: \([\p{L} ]{2,30}\))?$/u.test(text) ? text : '';
}

/** Where an office is, as its code says: its country, and the zone of its clock when the code settles it. */
interface Office { country: string | null; zone: string | null }
const UNPLACED: Office = { country: null, zone: null };

/**
 * An office's country and clock, read from its code, which opens with MRW's
 * number for its province: 001 to 048 for mainland Spain and the Balearic Islands,
 * Ceuta's and Melilla's offices among them, 052 for Gibraltar and 060 for
 * Andorra, all on Madrid's clock, and 070 to 089 for Portugal, on Lisbon's.
 * The Canary Islands' 049 and 050 keep a clock of their own, and nothing shows
 * whether their rows are written on the office's clock or on Madrid's. Those, and an
 * office named for a town of the Canary Islands or the Azores, have none. A pickup point's
 * code names no province, but an office of its town hands it the parcel: a
 * point in the town of an office of the same history is where that office is.
 */
function officeOf(location: string, points: ReadonlySet<string>, towns: ReadonlyMap<string, Office> = new Map()): Office {
  const office = /^((\d{3})\d{2})\s+(.+?)(?: \([\p{L} ]+\))?$/u.exec(location);
  if (!office) return UNPLACED;
  const town = office[3]!;
  if (points.has(office[1]!)) return towns.get(townKey(town)) ?? UNPLACED;
  const province = Number(office[2]);
  if (province >= 1 && province <= 50) return { country: 'ES', zone: province <= 48 && !regionHasTown('ES-CN', town) ? 'Europe/Madrid' : null };
  if (province >= 70 && province <= 89) return { country: 'PT', zone: regionHasTown('PT-20', town) ? null : 'Europe/Lisbon' };
  return province === 52 ? { country: 'GI', zone: 'Europe/Gibraltar' } : province === 60 ? { country: 'AD', zone: 'Europe/Andorra' } : UNPLACED;
}

/**
 * An office's label as readers see it: its town, with a hub's bracketed kind, without the office's code before it.
 * One in Portugal names its country, which the code said: Penafiel is also a town in Spain. "Corporate", which stands
 * where the town belongs on some orders, is no place.
 */
function mrwShownPlace(label: string, country: string | null): string {
  const place = label.replace(/^\d{5}\s+/, '');
  return place === 'Corporate' ? '' : country === 'PT' ? `${place}, PT` : place;
}

// The stages only the franchise that delivers writes, and the statuses that name it before its first round.
const DELIVERING = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);
const NAMES_DELIVERING_OFFICE = /^(?:pendiente de recibir en destino|recibido en franquicia de destino)$/i;
// The delivering office awaits the parcel, which is still elsewhere.
const AWAITED = /^pendiente de recibir en destino$/i;

/**
 * The pickup point a row's place links to, from the text its map link opens the map with: the place, the point's name, its
 * address over two lines, its phone and its hours. It gives the name and the address, or the one text a shorter link holds.
 */
function pointAddress(link: string | undefined): string {
  const args = /openMap\(([^()]*(?:\([^()]*\)[^()]*)*)\)/.exec(link ?? '')?.[1] ?? '';
  const texts = [...args.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(([, text]) => text!.replace(/\\(.)/g, '$1'));
  const lines = texts.length === 5 ? [texts[1]!, ...texts[2]!.split(/<br\s*\/?>/i)] : texts.length === 1 ? texts : [];
  return lines.map((text) => clean(text, 200)).filter((text) => /\p{L}{2}/u.test(text)).join('\n');
}

/** Where the map of a pickup point's link opens: the two numbers before its texts, latitude first. */
function pointOnMap(link: string | undefined): EventPoint | null {
  const at = /openMap\(\s*(-?\d{1,2}(?:\.\d{1,20})?)\s*,\s*(-?\d{1,3}(?:\.\d{1,20})?)\s*[,)]/.exec(link ?? '');
  return at ? eventPoint(at[1], at[2]) : null;
}

/** A wall clock's instant in the zone; none for a clock the zone skips when its clocks go forward. */
function instant(wall: string, zone: string): string | null {
  const placed = firstOccurrence(DateTime.fromISO(wall, { zone }));
  return placed.isValid && placed.toFormat("yyyy-MM-dd'T'HH:mm:ss") === wall ? placed.toISO({ suppressMilliseconds: true }) : null;
}

/** A row's clock: an instant when its office settles the zone, else the wall clock or the text as shown. */
function rowClock(rawDate: string, rawHour: string, zone: string | null): { time?: string; local_time?: string; provider_time_text?: string } {
  const clock = buildLocalDate(rawDate, rawHour);
  const time = zone && clock.local_time ? instant(clock.local_time, zone) : null;
  return time ? { time } : clock;
}

function summaryOnly(summary: MrwSummary): CarrierResult {
  const mapped = classifyMrwStatus(summary.status);
  if (!mapped) throw new IndeterminateError('MRW', 'MRW returned only an unrecognized summary');
  // The summary's date and hour are those of its current status, as the
  // history's first row shows. It names no office, so its clock stays local.
  const clock = buildLocalDate(summary.date, summary.hour).local_time;
  return { status: mapped.status, current_stage: mapped.stage, last_status_text: clean(summary.status, 160),
    last_update: null, ...(clock ? { last_update_local: clock } : {}), expected_delivery: null, summary_only: true, events: [] };
}

export function parseMrwHistory(html: string, raw: string, summary: MrwSummary): CarrierResult {
  const number = normalizeMrwNumber(raw);
  if (summary.number !== number) throw new SchemaError('MRW', 'Summary reference changed');
  const $ = load(html);
  const tables = $('#seguimientoEnvio table#grdHistorico');
  if (!tables.length) {
    const text = clean($('#seguimientoEnvio').text(), 200);
    if (/^Histórico de envío nacional ?VOLVER$/.test(text)) return summaryOnly(summary);
    throw new IndeterminateError('MRW', 'MRW returned no usable history page');
  }
  const subtitle = clean($('#seguimientoEnvio h2.page-subtitle').text(), 120);
  if (tables.length !== 1 || subtitle !== `Seguimiento del número de envío ${number}`
    || tables.children('thead').find('th').map((_, el) => clean($(el).text(), 64)).get().join('|') !== HISTORY_HEADERS) {
    throw new SchemaError('MRW', 'History does not identify the requested shipment');
  }
  // Rows that list each parcel's own scans sit between the shipment's rows.
  const rows = tables.children('tbody').children('tr')
    .filter((_, row) => !$(row).hasClass('table-bultos') || $(row).find('table[title="Desglose de bultos"]').length !== 1);
  if (!rows.length) throw new IndeterminateError('MRW', 'Shipment history is empty');
  if (rows.length > 500) throw new SchemaError('MRW', 'Shipment history is unexpectedly large');
  // A pickup point's place links to its map; a later row there, such as the
  // collection, shows its code without the link.
  const maps = new Map<string, EventPoint | null>();
  for (const row of rows.toArray()) {
    const place = $(row).children('td').eq(3);
    const code = /^\d{5}(?=\s)/.exec(officeLabel(place.text()))?.[0];
    const link = place.find('a[onclick*="openMap"]');
    if (code && link.length) maps.set(code, maps.get(code) ?? pointOnMap(link.attr('onclick')));
  }
  const points = new Set(maps.keys());
  // Where the offices of each town are, for the points among them; no clock for a town whose offices disagree.
  const towns = new Map<string, Office>();
  for (const row of rows.toArray()) {
    const location = officeLabel($(row).children('td').eq(3).text());
    const town = /^\d{5}\s+(.+?)(?: \([\p{L} ]+\))?$/u.exec(location)?.[1];
    if (!town || points.has(location.slice(0, 5))) continue;
    const office = officeOf(location, points);
    const known = towns.get(townKey(town)) ?? office;
    towns.set(townKey(town), { country: known.country === office.country ? office.country : null, zone: known.zone === office.zone ? office.zone : null });
  }
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  // The point the parcel waits at, or was collected from: its hand-over there, with only the collection above it.
  let pickup = '';
  let atPoint = true;
  // The country of the franchise that delivers, on the oldest row that names it: a return comes later.
  let destination: string | null = null;
  // MRW renders the current row first. Do not promote an older dated row when
  // the current scan has an unresolved clock or unrecognized status.
  for (const row of rows.toArray()) {
    const cells = $(row).children('td');
    if (cells.length !== 4) throw new SchemaError('MRW', 'Incomplete history row');
    const date = clean(cells.eq(0).text(), 32);
    const hour = paddedDate(clean(cells.eq(1).text(), 16));
    const rawStatus = clean(cells.eq(2).text(), 500);
    if (!rawStatus || rawStatus.length > 160) throw new SchemaError('MRW', 'History row lacks a bounded status');
    // A pickup point's place shows its town; its map link holds its address and coordinates.
    const location = officeLabel(cells.eq(3).text());
    const point = maps.get(location.slice(0, 5));
    const office = officeOf(location, points, towns);
    const clock = rowClock(date, hour, office.zone);
    const key = JSON.stringify([date, hour, rawStatus, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = classifyMrwStatus(rawStatus);
    const place = AWAITED.test(rawStatus) ? '' : mrwShownPlace(location, office.country);
    if (office.country && (DELIVERING.has(mapped?.stage ?? '') || NAMES_DELIVERING_OFFICE.test(rawStatus))) destination = office.country;
    if (atPoint && mapped?.stage === 'ready_for_pickup') {
      pickup ||= pointAddress(cells.eq(3).find('a[onclick*="openMap"]').attr('onclick'));
    } else if (events.length || mapped?.stage !== 'delivered' || !points.has(location.slice(0, 5))) atPoint = false;
    events.push({ description: mapped ? rawStatus : MRW_NEUTRAL_STATUS,
      ...(mapped ? { provider_status: rawStatus, stage: mapped.stage } : { original_description: rawStatus }),
      ...clock, ...(place ? { location: place } : {}), ...(point ? { point } : {}) });
  }
  const latest = events[0]!;
  const listed = rows.toArray().map((row) => {
    const cells = $(row).children('td');
    return { status: clean(cells.eq(2).text(), 500), date: clean(cells.eq(0).text(), 32), hour: paddedDate(clean(cells.eq(1).text(), 16)) };
  });
  // The summary can lag the history: a delivery reopened and attempted again
  // is listed above the delivery the summary still shows. The summary's own
  // row must be in the history, with only later rows above it.
  const at = listed.findIndex((row) => row.status === summary.status && paddedDate(row.date) === paddedDate(summary.date) && row.hour === summary.hour);
  const shown = at > 0 ? sortableClock(listed[at]!) : '';
  if (at < 0 || (at > 0 && (!shown || listed.slice(0, at).some((row) => !(sortableClock(row) >= shown))))) {
    throw new IndeterminateError('MRW', 'Current summary and history disagree');
  }
  const mapped = classifyMrwStatus(listed[0]!.status);
  // The newest row's instant is the last update, and the delivery's when it delivered.
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time ?? null }),
    ...(mapped?.status === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(pickup ? { pickup_point: pickup } : {}), ...(destination ? { destination_country: destination } : {}),
    expected_delivery: null, events: events.slice(0, 100) };
}
