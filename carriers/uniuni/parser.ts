import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { canadaProvinceTimeZone, epochSecondsTime, explicitOffsetTime, isoTime, settleGuessedClocks, sharedClockZone, usStateTimeZone, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { uniuniDropOffStage, uniuniPartnerStatus, uniuniStatus } from './status.js';

const PROVIDER = 'UniUni';

export function normalizeUniuniNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z0-9]{8,35}$/.test(number)) throw new InvalidInputError(PROVIDER, 'UniUni requires an alphanumeric tracking reference');
  return number;
}

/**
 * UniUni's detailed sentence on a delivery or a failed attempt says where the parcel was left, who took it or why
 * it was not handed over. It stands alone when it already holds the short summary, and follows it otherwise.
 */
function detailed(summary: string, detail: string): string {
  if (!detail || summary.toLowerCase().includes(detail.toLowerCase())) return summary;
  return detail.toLowerCase().includes(summary.toLowerCase()) ? detail : `${summary} (${detail})`;
}

/** UniUni's words without the "due to" left at their end when it gives no reason: "Delivery failed due to". */
const finished = (words: string): string => words.replace(/\s+due to[\s:.]*$/i, '');

/** Where UniUni's driver left the parcel, as its sentence on the delivery ends: "Delivered. (Recipient's front door)". */
const LEFT_AT = /^Delivered\. \((?!(?:handed|given|received|signed)\b)([^()]{3,200})\)$/i;

/** The shipper's name on a scan, unless it is an account number. */
function shipperName(value: unknown): string {
  const name = typeof value === 'string' ? clean(value, 120) : '';
  return /\p{L}{2}/u.test(name) && !/^\S*\d\S*$/.test(name) ? name : '';
}

/** Discovery only probes formats confirmed for individual parcels. */
export function normalizeUniuniRecognitionNumber(raw: string): string {
  const number = normalizeUniuniNumber(raw);
  if (!/^(?:UUS[A-Z0-9]{16}|UUSC\d{12}|U\d{15}|UR\d{17}|4C\d{9}US|[A-Z]{2}\d{2}(?:CA|US)A0[A-Z]\d{9}|JY\d{2}(?:CA\d{2}A|9V\d{2}[A-Z])\d{9}|N\d{2}[ET]\dD\d{10}|SPRCA\d{11})$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'UniUni recognition requires a supported parcel format');
  }
  return number;
}

function clock(raw: unknown): Pick<CarrierEvent, 'time'> & { local_time?: string; provider_time_text?: string } {
  if (raw == null) return {};
  if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'UniUni returned an invalid scan clock');
  // dateTime.ts is corrected epoch seconds. pathTime encodes local wall-clock
  // digits as UTC seconds and is not an instant, despite its numeric shape.
  if (raw.ts != null) {
    if (typeof raw.ts !== 'number' || !Number.isSafeInteger(raw.ts) || raw.ts < 1_000_000_000 || raw.ts >= 10_000_000_000) {
      throw new SchemaError(PROVIDER, 'UniUni returned invalid corrected scan seconds');
    }
    const time = epochSecondsTime(raw.ts);
    if (!time) throw new SchemaError(PROVIDER, 'UniUni returned an invalid corrected scan time');
    return { time: time.iso };
  }
  if (raw.localTime != null && typeof raw.localTime !== 'string') throw new SchemaError(PROVIDER, 'UniUni returned an invalid local scan clock');
  const text = clean(raw.localTime, 64);
  if (!text) return {};
  const parsed = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? DateTime.fromFormat(text, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' }) : null;
  // UTC validates calendar digits only. Without corrected seconds, preserve
  // the provider's clock instead of choosing an offset or borrowing a scan.
  return parsed?.isValid && parsed.toFormat('yyyy-MM-dd HH:mm:ss') === text
    ? { local_time: parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) }
    : { provider_time_text: text };
}

/**
 * A scan without corrected seconds read at the offset UniUni states for its local time, in seconds. Its older
 * replies stated none, and then the zone they named was not always the clock's.
 */
function statedOffsetTime(raw: unknown, local: string | undefined): ParsedTime | null {
  if (!local || !isRecord(raw) || typeof raw.offsetByGMT !== 'number' || raw.offsetByGMT % 900 !== 0 || Math.abs(raw.offsetByGMT) > 50_400) return null;
  const minutes = Math.abs(raw.offsetByGMT) / 60;
  const digits = (value: number) => String(value).padStart(2, '0');
  return explicitOffsetTime(`${local}${raw.offsetByGMT < 0 ? '-' : '+'}${digits(Math.floor(minutes / 60))}:${digits(minutes % 60)}`);
}

/**
 * A scan without corrected seconds read on the zone UniUni names for it, when
 * its province keeps that clock then. A scan with corrected seconds is always
 * on the zone named with it, but a cross-border shipper's can name another
 * country's (London for a scan in Quebec), and one with no province names no
 * place to check the zone against.
 */
function namedZoneTime(raw: unknown, province: unknown, local: string | undefined): ParsedTime | null {
  if (!local || !isRecord(raw) || typeof raw.timezone !== 'string' || raw.timezone.length > 80) return null;
  const place = usStateTimeZone(province) ?? canadaProvinceTimeZone(province);
  const zone = place ? sharedClockZone([raw.timezone, place], local) : null;
  return zone ? isoTime(local, zone) : null;
}

// A forwarder's place written from the country down: "Canada/ON/Toronto".
const COUNTRY_FIRST = /^Canada\/([A-Z]{2})\/([^/]+)$/;
const COUNTRY_ENDING = /[\s,]+(?:Canada|CA|United States|USA|US)$/i;

/** A scan's city and province. A forwarder's scans carry both and the country in the city, as "Mississauga ON Canada". */
function scanPlace(city: string, province: string): string {
  const parts = COUNTRY_FIRST.exec(city);
  if (parts) return `${parts[2]!.trim()}, ${parts[1]!}`;
  const ending = city.replace(COUNTRY_ENDING, '').split(/[\s,]+/).slice(1).at(-1);
  return city && province && ending?.toUpperCase() !== province.toUpperCase() ? `${city}, ${province}` : city || province;
}

export function parseUniuni(payload: unknown, rawNumber: string, readAt = new Date()): CarrierResult {
  const number = normalizeUniuniNumber(rawNumber);
  if (!isRecord(payload) || typeof payload.status !== 'string') throw new SchemaError(PROVIDER);
  if (payload.status !== 'SUCCESS') throw new IndeterminateError(PROVIDER, 'UniUni returned an inconclusive lookup response');
  if (!isRecord(payload.data) || !Array.isArray(payload.data.valid_tno) || payload.data.valid_tno.length > 25
    || !payload.data.valid_tno.every(isRecord) || typeof payload.data.invalid_tno !== 'string' || payload.data.invalid_tno.length > 1000) {
    throw new SchemaError(PROVIDER);
  }
  const valid = payload.data.valid_tno;
  const invalid = payload.data.invalid_tno.split(',').map(value => value.trim()).filter(Boolean);
  if (invalid.length === 1 && invalid[0] === number && !valid.length) throw new NotFoundError(PROVIDER);
  if (!valid.length && !invalid.length) throw new IndeterminateError(PROVIDER, 'UniUni returned no tracking result');
  if (invalid.length || valid.length !== 1 || valid[0]!.tno !== number) {
    throw new SchemaError(PROVIDER, 'UniUni did not return one unambiguous matching parcel');
  }
  const item = valid[0]!;
  if (item.is_master != null && item.is_master !== true && item.is_master !== false
    && item.is_master !== 0 && item.is_master !== 1 && item.is_master !== '0' && item.is_master !== '1') {
    throw new SchemaError(PROVIDER, 'UniUni returned an unrecognized parcel type');
  }
  // A master reference can include unfinished pieces alongside a delivered
  // one. Only an independently identified single parcel is supported here.
  if (item.is_master === true || item.is_master === 1 || item.is_master === '1' || item.master_tno
    || (item.orders_list !== undefined && (!Array.isArray(item.orders_list) || item.orders_list.length))) {
    throw new IndeterminateError(PROVIDER, 'UniUni returned a multi-piece shipment');
  }
  if (!Array.isArray(item.spath_list) || item.spath_list.length > 500) throw new SchemaError(PROVIDER);
  const events: CarrierEvent[] = [];
  const statuses: (ClassifiedStatus | undefined)[] = [];
  const guesses: (ParsedTime | null)[][] = [];
  const seen = new Set<string>();
  let address = '';
  let sender = '';
  const scans: unknown[] = item.spath_list;
  // The public client displays this oldest-first list in reverse. Keep that
  // sequence when the newest clock is incomplete, including equal-time scans.
  for (const scan of [...scans].reverse()) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, 'UniUni returned an incomplete scan');
    // A partner courier's scans after a handover, and a Uni Store drop-off,
    // come without UniUni's English summary: their only wording is that
    // party's own scan text. A drop-off row has no status code either.
    const partner = scan.description_en === undefined && scan.code === undefined && typeof scan.pathInfo === 'string';
    const summary = finished(clean(partner ? scan.pathInfo : scan.description_en, partner ? 200 : 500));
    const state = typeof scan.state === 'number' && Number.isSafeInteger(scan.state) && scan.state >= 0 ? scan.state : undefined;
    if (!summary || (state === undefined && !(partner && scan.state === undefined))) {
      throw new SchemaError(PROVIDER, 'UniUni returned a scan without status or public wording');
    }
    const mapped = state === undefined ? uniuniDropOffStage(summary) : partner ? uniuniPartnerStatus(state, summary) : uniuniStatus(state);
    const location = scanPlace(clean(scan.city, 100), clean(scan.province, 20));
    // The scan at the recipient's door carries UniUni's detailed sentence and the
    // recipient's address. Operators, coordinates and proof pictures are not read.
    const door = mapped?.stage === 'delivered' || mapped?.stage === 'failed_attempt';
    const description = door && !partner && typeof scan.pathInfo === 'string' ? detailed(summary, finished(clean(scan.pathInfo, 500))) : summary;
    if (door && !address && typeof scan.pathAddress === 'string') address = clean(scan.pathAddress, 300);
    sender ||= shipperName(scan.shipper);
    const read = clock(scan.dateTime);
    const event: CarrierEvent = { description, ...(state === undefined ? {} : { provider_code: String(state) }), ...read,
      ...(location ? { location } : {}), ...(mapped ? { stage: mapped.stage } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) {
      seen.add(key); events.push(event); statuses.push(mapped);
      guesses.push([statedOffsetTime(scan.dateTime, read.local_time), namedZoneTime(scan.dateTime, scan.province, read.local_time)]);
    }
  }
  if (!events.length) throw new IndeterminateError(PROVIDER, 'UniUni returned no parcel history');
  // That reading stands only in the list's order against the scans with corrected seconds, and not after the lookup.
  settleGuessedClocks(events.map((event, index) => ({
    known: event.time ? { iso: event.time, timestamp: Date.parse(event.time) } : null, guesses: guesses[index]!,
  })), readAt.getTime()).forEach((settled, index) => {
    const event = events[index]!;
    if (event.time || !settled) return;
    event.time = settled.iso;
    delete event.local_time;
  });
  const latest = events[0]!;
  const mapped = statuses[0];
  // UniUni delivers within the United States and Canada; the parcel names which.
  const country = item.country === 'US' || item.country === 'CA' ? item.country : undefined;
  const note = mapped?.stage === 'delivered' ? LEFT_AT.exec(latest.description!)?.[1] : undefined;
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: null, ...(mapped?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(country ? { destination_country: country } : {}), ...(sender ? { sender_name: sender } : {}),
    ...(address ? { receiver_address: address } : {}), ...(note ? { delivery_note: note } : {}), events: events.slice(0, 100) };
}
