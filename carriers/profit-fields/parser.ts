import { isProfitFieldsReference } from '../../core/detection/profitFields.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay, countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { beforeLanding, profitFieldsStage } from './status.js';

export const PROVIDER = 'Profit Fields';
export const PROFIT_FIELDS_ENDPOINT = 'https://8dt.com/api/tracking/query';

export function normalizeProfitFieldsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^[A-Z0-9]{5,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Profit Fields needs a parcel reference');
  if (!isProfitFieldsReference(number)) throw new NoHistoryError(PROVIDER, 'The guest lookup does not support this reference', { reason: 'unsupported_reference' });
  return number;
}

function text(value: unknown, limit = 1000): string {
  if (typeof value !== 'string' || value.length > limit) throw new SchemaError(PROVIDER, 'Profit Fields returned an invalid tracking field');
  return clean(value, limit);
}

function identity(row: JsonObject, key: string): string {
  return normalizeTrackingNumber(text(row[key], 64));
}

function state(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(value)) throw new SchemaError(PROVIDER, 'Profit Fields returned an invalid scan state');
  return value;
}

function clock(raw: unknown, rawZone: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const value = text(raw, 64);
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/.exec(value);
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) throw new SchemaError(PROVIDER, 'Profit Fields returned an invalid scan clock');
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
  const zone = rawZone === null || rawZone === undefined ? '' : text(rawZone, 64);
  const offset = /^\(UTC ([+-]\d{2}:\d{2})\)$/.exec(zone);
  if (offset) {
    const instant = explicitOffsetTime(wall + offset[1]);
    if (!instant || !/^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset[1]!)
      || /^[-+]14:(?!00)/.test(offset[1]!)) throw new SchemaError(PROVIDER, 'Profit Fields returned an invalid scan offset');
    return { time: instant.iso };
  }
  return { local_time: wall };
}

/** A scan's whole wording, in English when it has one. */
function description(row: JsonObject): string {
  const english = row.eventEn === null || row.eventEn === undefined ? '' : text(row.eventEn);
  const chinese = row.eventCn === null || row.eventCn === undefined ? '' : text(row.eventCn);
  const wording = english || chinese;
  if (!wording || /[<>]/.test(wording)) throw new SchemaError(PROVIDER, 'Profit Fields returned no logistics description');
  return wording;
}

/** The wording the status map reads: without a link, a recipient, a signer or a phone that follows it. */
function statusWording(wording: string): string {
  return wording.split(/https?:\/\/|(?:recipient|consignee|signed\s+by|received\s+by|phone|签收人|收件人|电话)\s*[:：]?/i, 1)[0]!.trim();
}

/**
 * A scan's place. The consolidated line writes the parcel's destination ahead of each of them, alone where it names no
 * town: its sorting centre is "IT, Shenzhen", and the order, the export and the take-off are "IT" too.
 */
function scanPlace(location: string, wording: string, destination: string | null): string {
  const [, code, town = ''] = /^([A-Z]{2})(?:\s*,\s*(\S.*))?$/.exec(location) ?? [];
  if (!code || code !== destination) return location;
  if (town && wording.toLowerCase().includes(`${town.toLowerCase()} sorting cent`)) return town;
  return beforeLanding(wording) && (!town || /^linehaul agent$/i.test(town)) ? '' : location;
}

// Who took the parcel or where the courier left it, as iMile's delivery says it: "Delivered, Receiver Type:【Back door】.".
const RECEIVER_TYPE = /\bReceiver Type\s*[:：]\s*【\s*([^【】]{1,80}?)\s*】/iu;
// SpeedX's delivery names the place in its own words: "Delivered. Position: Lobby".
const LEFT_AT = /^delivered\. position: (?!meet customer)([^.:]{2,60}?)\.?$/i;
const SPOT = /\b(?:door|mail ?box|letter ?box|post ?box|parcel box|locker|porch|garage|garden)\b/iu;

function receiverOf(wording: string): Pick<CarrierResult, 'signed_by' | 'delivery_note'> {
  const spot = LEFT_AT.exec(wording)?.[1];
  if (spot) return { delivery_note: spot };
  const receiver = RECEIVER_TYPE.exec(wording)?.[1] ?? '';
  if (!/\p{L}/u.test(receiver)) return {};
  return SPOT.test(receiver) ? { delivery_note: receiver } : { signed_by: receiver };
}

export function parseProfitFields(payload: unknown, raw: string): CarrierResult {
  const number = normalizeProfitFieldsNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'Profit Fields returned no tracking envelope');
  if (payload.code === 429) throw new RateLimitedError(PROVIDER);
  if ([401, 403].includes(payload.code)) throw new ChallengeError(PROVIDER, 'Profit Fields refused public tracking');
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'Profit Fields did not complete the lookup');
  if (!isRecord(payload.data) || !Array.isArray(payload.data.items) || payload.data.items.length !== 1) throw new SchemaError(PROVIDER, 'Profit Fields returned no unique tracking record');
  const record: unknown = payload.data.items[0];
  if (!isRecord(record) || identity(record, 'queryNumber') !== number || identity(record, 'id') !== number) throw new SchemaError(PROVIDER, 'Profit Fields returned another requested reference');
  if (record.found === false) {
    if (record.status === 'notfound' && record.carrier === '' && Array.isArray(record.timeline) && !record.timeline.length
      && Array.isArray(record.flowLayout) && !record.flowLayout.length
      && ['number', 'trackingNumber', 'transferNumber', 'orderId', 'customerOrderNo'].every(key => record[key] === undefined || record[key] === null || record[key] === '')) {
      throw new NotFoundError(PROVIDER);
    }
    throw new SchemaError(PROVIDER, 'Profit Fields returned a mixed absence record');
  }
  if (record.found !== true || identity(record, 'trackingNumber') !== number || !Array.isArray(record.timeline)
    || record.timeline.length > 500) throw new SchemaError(PROVIDER, 'Profit Fields returned an unbound parcel or invalid history');
  if (!record.timeline.length) throw new NoHistoryError(PROVIDER, 'Profit Fields returned no dated history');
  const destination = record.destination === null || record.destination === undefined ? '' : text(record.destination, 100);
  const country = countryCode(destination);
  const summary = state(record.nodeStatus), events: CarrierEvent[] = [], seen = new Set<string>();
  for (const row of record.timeline as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Profit Fields returned an invalid scan');
    const code = state(row.nodeStatus), wording = description(row), stage = profitFieldsStage(code, statusWording(wording));
    const location = row.location === null || row.location === undefined ? '' : scanPlace(text(row.location, 250), wording, country);
    const event: CarrierEvent = { ...clock(row.time, row.timeZone), description: wording,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); events.push(event); }
  }
  const newest = events[0]!;
  // The record's state is its newest scan's, which the timeline can leave uncoded; only two different codes contradict.
  if (newest.provider_code !== undefined && summary !== newest.provider_code) throw new SchemaError(PROVIDER, 'Profit Fields returned a contradictory current state');
  const stage = profitFieldsStage(summary, statusWording(newest.description!));
  // The record's status follows the code of the signature, which can come on a centre's receipt too (`profitFieldsStage`).
  if (record.status === 'delivered' && stage && stage !== 'delivered' && summary !== 'SIGNED') throw new SchemaError(PROVIDER, 'Profit Fields returned contradictory delivery states');
  let partner: string | undefined;
  if (record.transferNumber !== null && record.transferNumber !== undefined && record.transferNumber !== '') {
    partner = identity(record, 'transferNumber');
    if (!/^(?=.*\d)[A-Z0-9]{5,40}$/.test(partner)) throw new SchemaError(PROVIDER, 'Profit Fields returned an invalid partner reference');
  }
  const receiver = record.receiver === null || record.receiver === undefined ? '' : text(record.receiver, 120);
  // `carrier` is a commodity label, not the delivery company. Keep the declared transfer number whole.
  return { status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(summary ? { provider_code: summary } : {}), last_status_text: newest.description, last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}), expected_delivery: null,
    ...(country ? { destination_country: country } : destination ? { destination_country_name: destination } : {}),
    ...(partner && partner !== number ? { delivery_tracking_number: partner } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(stage === 'delivered' ? receiverOf(events.find(event => event.stage === 'delivered')?.description ?? '') : {}),
    ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100) };
}
