import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { alpha3Country } from '../../places/alpha3.js';
import { maerskStage } from './status.js';

export const PROVIDER = 'Maersk eCommerce';
export const MAERSK_MAX_BYTES = 1_000_000;

// 1M, then the client's seven-character code with a letter in it and ten digits, or SpeedX's own
// number for a parcel SpeedX delivers.
const NUMBER = /^1M(?:(?=[A-Z0-9]{0,6}[A-Z])[A-Z0-9]{7}\d{10}|SPX[A-Z]{3}\d{18})$/;
const MAX_EVENTS = 100;
const LOCAL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})([+-](?:0\d|1[0-4]):[0-5]\d)?$/;
const OFFSET = /^[+-](?:0\d|1[0-4]):[0-5]\d$/;

/** The last-mile carriers Maersk names, as catalog ids, by the destination for a network with one company per country. */
const PARTNERS: Readonly<Record<string, string | Readonly<Record<string, string>>>> = {
  AMAZON: 'amazon-logistics',
  'COLIS PRIVE': 'colis-prive',
  DEUTSCHEPOST: 'dhl',
  ONTRAC: 'ontrac',
  PAACK: 'paack',
  SPEEDX: 'speedx',
  USPS: 'usps',
  DPD: { AT: 'dpd-at' },
};

/** A Maersk eCommerce parcel number; anything else is not one its tracker is asked about. */
export function normalizeMaerskNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Maersk eCommerce parcel numbers are 1M, then a seven-character client code and ten digits or a SpeedX number');
  return number;
}

function text(record: Record<string, unknown>, key: string, max: number): string {
  const value = record[key];
  if (value == null) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Maersk eCommerce returned a malformed ${key}`);
  return clean(value, max);
}

/**
 * A scan's clock. Maersk states an offset for its own scans and most
 * partners', in a field of its own or behind the clock, as on Colis Privé's;
 * that clock is an instant and must agree with `utcDateTime`.
 * A partner scan without one, such as DPD's, keeps its wall clock.
 */
function scanClock(row: Record<string, unknown>): Pick<CarrierEvent, 'time' | 'local_time'> {
  const [, local, written] = LOCAL_CLOCK.exec(text(row, 'localDateTime', 32)) ?? [];
  if (!local) throw new SchemaError(PROVIDER, 'Maersk eCommerce returned an invalid scan clock');
  const offset = written ?? text(row, 'timeZoneOffset', 8);
  if (!offset) return { local_time: local };
  if (!OFFSET.test(offset)) throw new SchemaError(PROVIDER, 'Maersk eCommerce returned an invalid scan offset');
  const time = explicitOffsetTime(`${local}${offset}`);
  const utc = explicitOffsetTime(text(row, 'utcDateTime', 32));
  if (!time || (utc && utc.timestamp !== time.timestamp)) throw new SchemaError(PROVIDER, 'Maersk eCommerce returned clocks that disagree');
  return { time: time.iso };
}

// A client that ships for shops, or an account's code, is not who sent the parcel.
const CLIENT_NAME = /^\p{L}[\p{L} .&'’+-]{2,59}$/u;
const SHIPPING_COMPANY = /\b(?:b2c|cainiao|dhl|express|fulfil\w*|global-?e|logistics?|maersk|parcels?|post|shipping|visible scm|e-?commerce)\b/i;

/** The shop that sends the parcel: `customerCode` is Maersk's client by name, with underscores for spaces. */
function shop(payload: Record<string, unknown>): string {
  const name = clean(text(payload, 'customerCode', 80).replace(/_/g, ' '), 80);
  return CLIENT_NAME.test(name) && !SHIPPING_COMPANY.test(name) ? name : '';
}

/** The partner's number, when Maersk names a partner the catalog tracks and the number is one of its own. */
function handoff(payload: Record<string, unknown>, country: string | undefined): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const named = PARTNERS[text(payload, 'lastMileCarrier', 64).toUpperCase()];
  const partner = typeof named === 'string' ? named : named && country ? named[country] : undefined;
  const given = normalizeTrackingNumber(text(payload, 'trackingNumber', 64));
  // Colis Privé's page opens on the number with the recipient's postcode after it, as its barcode has it.
  const barcode = partner === 'colis-prive' ? normalizeTrackingNumber(text(payload, 'clientParcelBarcode', 64)) : '';
  const number = given && barcode.startsWith(given) ? barcode : given;
  if (!partner || !/^[A-Z0-9]{4,40}$/.test(number)) return {};
  return (detectCarrierMatch(number).candidates as string[]).includes(partner)
    ? { delivery_carrier: partner, delivery_tracking_number: number } : {};
}

/**
 * The reply of `GET /ecommerce/tracking/public/packages/{number}`: one parcel,
 * its scans newest first, the destination and the last-mile carrier. Only a
 * reply whose `maerskTrackingNumber` is the whole number asked is read. The
 * client's order number and the partner's tracking link are never read.
 */
export function parseMaersk(payload: unknown, raw: string): CarrierResult {
  const number = normalizeMaerskNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  if (normalizeTrackingNumber(text(payload, 'maerskTrackingNumber', 64)) !== number) {
    throw new SchemaError(PROVIDER, 'Maersk eCommerce returned a different parcel');
  }
  const rows = payload.trackingEvents;
  if (!Array.isArray(rows) || rows.length > 500 || !rows.every(isRecord)) throw new SchemaError(PROVIDER);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const code = text(row, 'maerskStatusCode', 16);
    const description = text(row, 'maerskStatusDescription', 300);
    if (!/^\d{5}$/.test(code) || !description) throw new SchemaError(PROVIDER, 'Maersk eCommerce returned an incomplete scan');
    const clock = scanClock(row);
    const location = [text(row, 'city', 100), text(row, 'region', 80)].filter(Boolean).join(', ');
    // The tracker lists a scan a partner reports twice as two rows; it is one scan.
    const key = JSON.stringify([clock.time ?? clock.local_time, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = maerskStage(code, description, text(row, 'maerskTrackingStatusGroup', 64), row.isExceptionEventType === true);
    events.push({ ...clock, description, ...(location ? { location } : {}), provider_code: code,
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  const newest = events[0]!;
  const staged = events.find((event) => event.stage);
  const delivery = events.find((event) => event.stage === 'delivered');
  const destination = isRecord(payload.destinationAddress) ? payload.destinationAddress : {};
  const country = alpha3Country(text(destination, 'countryIso3', 3)) ?? undefined;
  const town = [text(destination, 'city', 100), text(destination, 'stateOrProvince', 80)].filter(Boolean).join(', ');
  // The tracker shows this day as the expected delivery, with a clock that names no zone.
  const estimate = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}$/.exec(text(payload, 'estimatedDeliveryDate', 32))?.[1];
  const service = text(payload, 'serviceName', 80).replace(/_/g, ' ');
  const sender = shop(payload);
  return {
    status: staged ? languageStageStatus(staged.stage as Stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: delivery || !estimate ? null : estimate,
    ...(delivery?.time ? { delivered_at: delivery.time } : {}),
    ...(service ? { service_name: service } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(country ? { destination_country: country } : {}),
    ...handoff(payload, country),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
