/**
 * Envíopack's trackers. The Argentine tracker at tracking.enviopack.com.ar and the Mexican one at
 * tracking.enviopack.com.mx run the same script against their own API: `GET api.enviopack.com/tracking/<number>`
 * and `GET api-mx.enviopack.com/tracking/<number>`. A number either holds answers HTTP 200 and a list of
 * shipments, which the script reads the first of: the number (`tracking_number`), the courier that delivers
 * (`correo`: `id`, `nombre`, `telefono`), and the scans oldest first (`tracking`: `fecha`, `mensaje`).
 * The shipment also names its destination town and province (`localidad`, `provincia`); its delivery mode and a
 * delivery estimate, which neither tracker shows, are not read. A number it does not hold answers HTTP 404 with the message
 * "No existe un envío con el nº de tracking informado".
 *
 * A scan's `fecha` is a day, a Spanish month and a minute without a year ("14 de marzo 10:32"); the page
 * shows it as it comes, so it is kept as a wall clock.
 */
import { DateTime } from 'luxon';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withoutEmail } from '../../core/result/email.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

/** One of Envíopack's national trackers. */
export interface EnviopackSite {
  readonly carrier: 'enviopack-ar' | 'enviopack-mx';
  readonly provider: string;
  readonly country: 'AR' | 'MX';
  /** The country's name, as a courier's name can carry it ("Urbano Argentina"). */
  readonly countryName: string;
  /** Where the lookup's day is read, to give a scan its year. */
  readonly zone: string;
  readonly page: string;
  readonly lookup: string;
}

export const ENVIOPACK_AR: EnviopackSite = {
  carrier: 'enviopack-ar', provider: 'Envíopack Argentina', country: 'AR', countryName: 'Argentina',
  zone: 'America/Argentina/Buenos_Aires', page: 'https://tracking.enviopack.com.ar', lookup: 'https://api.enviopack.com/tracking/',
};

export const ENVIOPACK_MX: EnviopackSite = {
  carrier: 'enviopack-mx', provider: 'Envíopack México', country: 'MX', countryName: 'México',
  zone: 'America/Mexico_City', page: 'https://tracking.enviopack.com.mx', lookup: 'https://api-mx.enviopack.com/tracking/',
};

export const ENVIOPACK_MAX_BYTES = 512 * 1024;
const MAX_SHIPMENTS = 20;
const MAX_EVENTS = 300;
// Envíopack publishes no layout; its form asks for at least five characters. Letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// "14 de marzo 10:32": a day, a Spanish month and a minute, which both trackers cut from the end. A weekday
// before it or a year after the month, should the API add one, is read.
const CLOCK = /^(?:[a-záéíóú]+,? )?(\d{1,2}) de ([a-záéíóú]+)\.?(?: del? (\d{4}))?,? (?:- )?(?:a las )?(\d{1,2}):(\d{2})$/;
const MONTHS: ReadonlyMap<string, number> = new Map([
  ['enero', 1], ['ene', 1], ['febrero', 2], ['feb', 2], ['marzo', 3], ['mar', 3], ['abril', 4], ['abr', 4], ['mayo', 5], ['may', 5],
  ['junio', 6], ['jun', 6], ['julio', 7], ['jul', 7], ['agosto', 8], ['ago', 8], ['septiembre', 9], ['setiembre', 9], ['sep', 9],
  ['sept', 9], ['set', 9], ['octubre', 10], ['oct', 10], ['noviembre', 11], ['nov', 11], ['diciembre', 12], ['dic', 12],
]);
// A leap day can need four years back.
const YEARS_BACK = 4;
// A scan listed before another can carry a slightly later clock.
const LISTED_LATER_DAYS = 30;
// The API's message for a number it does not hold.
const NOT_FOUND = /^No existe un env[ií]o con el n[º°o]?\.? de tracking informado/i;
// The courier ids the trackers show as Envíopack itself: its own fleet and Rayo, which the older tracker relabels.
const OWN_COURIERS = /^(?:enviopack|rayo_entregas(?:_ftl|_ltl)?)$/i;
// A clause naming who received or signed, or an identity document, to the end of the wording.
const RECEIVER = /\s*[,;:\-–]?\s*(?<![\p{L}])(?:recibi[óo]|recibid[oa] por|firm[óo]|firmad[oa] por|D\.?N\.?I\.?|documento)(?![\p{L}])[\s\S]*$/iu;
// "Recibió: ANA PEREZ DNI 00000000": the person who received or signed, up to their identity document or phone.
const SIGNER = /(?<![\p{L}])(?:recibi[óo]|recibid[oa] por|firm[óo]|firmad[oa] por)\s*:?\s*(?!(?:D\.?N\.?I\.?|documento)(?![\p{L}]))(\p{L}[\p{L} .'’-]{1,78}?)(?=\s*(?:[,;:\-–.]?\s*(?:D\.?N\.?I\.?|documento|tel|cel)(?![\p{L}])|[,;:.(]|\d|$))/iu;
// What is left at the end once a phone number or an address is cut: the words that led to it.
const LEFT_OVER = /(?:[\s,;:\-–]+|\s+(?:al|a|o|u|y|e|en|por|con|del|de)(?![\p{L}]))+$/iu;
// A phone number and the word that introduces it.
const PHONE =/\s*[,;:\-–]?\s*(?<![\p{L}])(?:tel(?:[ée]fono)?|cel(?:ular)?|whats\s?app|wsp)(?![\p{L}])\.?\s*:?\s*\+?\d[\d\s().-]{5,}\d/giu;

/**
 * The wordings of the trackers' own translations for a shipment's steps, accents dropped. The two still
 * at the seller are registered; the courier taking the parcel is accepted.
 */
const OWN_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['el envio esta en el deposito del vendedor', 'registered'],
  ['el envio esta listo para ser despachado', 'registered'],
  ['el envio fue retirado por el correo', 'accepted'],
  ['el correo ya tiene tu paquete', 'accepted'],
  ['el envio ha sido entregado exitosamente', 'delivered'],
]);

const plain = (wording: string) => normalizeStatusWording(wording).normalize('NFD').replace(/\p{M}/gu, '').replace(/[.!]+$/, '');

/** Envíopack's own wordings for a shipment's steps; the couriers' scans fall to the shared rules. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => OWN_STAGES.get(plain(wording)), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An Envíopack number, upper case and without spaces, as the tracker takes it from its address. */
export function normalizeEnviopackNumber(raw: string, site: EnviopackSite): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(site.provider, `${site.provider} numbers are 5 to 40 letters and digits`);
  return number;
}

/**
 * The answer to a lookup the API refused: its not-found message is a number it does not hold, a refusal
 * it words as JSON is inconclusive, and anything else, such as a missing route, a moved service.
 */
export function enviopackRefusal(status: number, body: string, site: EnviopackSite): Error {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    reply = null;
  }
  const message = isRecord(reply) ? text(reply.message, 200) : '';
  if (status === 404 && NOT_FOUND.test(message)) return new NotFoundError(site.provider);
  if (status === 400 && message) return new IndeterminateError(site.provider, `${site.provider} refused the lookup`);
  return new TransportError(site.provider, `${site.provider} tracker is unavailable`, { status });
}

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * A scan's wall clock. The API gives a day, a month and a minute without a year: the year is the latest
 * that puts the clock no later than `bound`, the day after the lookup in the site's country for the newest
 * scan, and a month after the scan listed after it for the others. No offset is assigned.
 */
function wallClock(value: unknown, bound: string, site: EnviopackSite): string {
  const match = CLOCK.exec(text(value, 80).normalize('NFC').toLowerCase());
  const month = match ? MONTHS.get(match[2]!) : undefined;
  const [day, hour, minute] = match ? [Number(match[1]), Number(match[4]), Number(match[5])] : [0, 0, 0];
  if (!match || !month || hour > 23 || minute > 59) throw new SchemaError(site.provider, `${site.provider} returned an invalid scan time`);
  const latest = Number(bound.slice(0, 4));
  const years = match[3] ? [Number(match[3])] : Array.from({ length: YEARS_BACK + 1 }, (_, back) => latest - back);
  for (const year of years) {
    const date = calendarDay(year, month, day);
    const local = date ? `${date}T${pad(hour)}:${pad(minute)}:00` : '';
    if (local && (match[3] || local <= bound)) return local;
  }
  throw new SchemaError(site.provider, `${site.provider} returned an invalid scan time`);
}

/** A wall clock moved by whole days; UTC only does the calendar arithmetic. */
function plusDays(local: string, days: number): string {
  return DateTime.fromISO(local, { zone: 'UTC' }).plus({ days }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** A scan's wording without e-mail addresses, phone numbers, or who received or signed, and the words left introducing them. */
function wording(value: unknown): string {
  const whole = clean(value, 400);
  const text = withoutEmail(whole).replace(PHONE, '').replace(RECEIVER, '');
  if (text === whole) return clean(whole, 300);
  return clean(text.replace(/\s+([,;:.])/g, '$1').replace(LEFT_OVER, ''), 300);
}

/** The person a delivery's own wording says received or signed for the parcel, without their identity document. */
function signer(value: unknown): Pick<CarrierResult, 'signed_by'> {
  const name = clean(SIGNER.exec(withoutEmail(clean(value, 400)).replace(PHONE, ''))?.[1], 80);
  return name ? { signed_by: name } : {};
}

/** The destination's town and province, the recipient's. */
function destination(shipment: Record<string, unknown>): Pick<CarrierResult, 'receiver_address'> {
  const place = [...new Set([text(shipment.localidad, 80), text(shipment.provincia, 80)].filter((part) => /\p{L}{2}/u.test(part)))].join(', ');
  return place ? { receiver_address: place } : {};
}

/**
 * The courier the shipment names, when the catalog knows it in the site's country and its rules fit the
 * number: the tracker then follows the parcel under that courier's own number, the one asked.
 */
function courier(value: unknown, number: string, site: EnviopackSite): string | undefined {
  if (!isRecord(value)) return undefined;
  const name = text(value.nombre, 80);
  if (!name || OWN_COURIERS.test(text(value.id, 80))) return undefined;
  const candidates = detectCarrierMatch(number).candidates as readonly string[];
  for (const id of [carrierIdFromName(`${name} ${site.countryName}`), carrierIdFromName(name)]) {
    const definition = id ? CARRIER_DEFINITIONS[id as keyof typeof CARRIER_DEFINITIONS] : undefined;
    if (id && !id.startsWith('enviopack-') && definition?.countries?.includes(site.country) && candidates.includes(id)) return id;
  }
  return undefined;
}

/** The shipment the tracker shows for one number: its scans newest first, staged by their wording, and its courier. */
export function parseEnviopackReply(body: string, raw: string, site: EnviopackSite, now = Date.now()): CarrierResult {
  const number = normalizeEnviopackNumber(raw, site);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(site.provider, `${site.provider} returned a reply that is not JSON`);
  }
  if (!Array.isArray(reply) || reply.length > MAX_SHIPMENTS) throw new SchemaError(site.provider, `${site.provider} returned an invalid list of shipments`);
  if (!reply.length) throw new NotFoundError(site.provider);
  // The older tracker asks which of several shipments under one number is the reader's; nothing here can tell.
  if (reply.length > 1) throw new IndeterminateError(site.provider, `${site.provider} holds several shipments under the number`);
  const shipment: unknown = reply[0];
  if (!isRecord(shipment)) throw new SchemaError(site.provider, `${site.provider} returned an invalid shipment`);
  const echoed = shipment.tracking_number;
  if (echoed !== undefined && echoed !== null && normalizeTrackingNumber(text(echoed, 80)).toUpperCase() !== number) {
    throw new IndeterminateError(site.provider, `${site.provider} answered for another number`);
  }
  const scans: unknown = shipment.tracking ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(site.provider, `${site.provider} returned an invalid list of scans`);
  if (shipment.correo !== undefined && shipment.correo !== null && !isRecord(shipment.correo)) {
    throw new SchemaError(site.provider, `${site.provider} returned an invalid courier`);
  }
  const partner = courier(shipment.correo, number, site);

  // The API lists the scans oldest first and the page shows them newest first.
  let bound = DateTime.fromMillis(now, { zone: site.zone }).plus({ days: 1 }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const raws = new Map<CarrierEvent, unknown>();
  for (const scan of [...(scans as unknown[])].reverse()) {
    if (!isRecord(scan)) throw new SchemaError(site.provider, `${site.provider} returned an invalid scan`);
    const local = wallClock(scan.fecha, bound, site);
    bound = plusDays(local, LISTED_LATER_DAYS);
    const description = wording(scan.mensaje);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const own = statusMap.stage(null, description);
    const worded = own ? { stage: own, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    const event: CarrierEvent = { local_time: local, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    raws.set(event, scan.mensaje);
    events.push(event);
  }
  // Newest first, as the page shows them; the reply's order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  if (!events.length) throw new NoHistoryError(site.provider, undefined, { reason: 'listed', ...(partner ? { deliveryCarrier: partner } : {}) });

  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(partner ? { delivery_carrier: partner } : {}),
    destination_country: site.country,
    ...destination(shipment),
    ...(stage === 'delivered' ? signer(raws.get(events.find((event) => event.stage === 'delivered')!)) : {}),
    events,
  };
}
