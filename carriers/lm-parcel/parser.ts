import { DateTime } from 'luxon';
import { isLmParcelReference } from '../../core/detection/lmParcel.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { Recognition } from '../../core/adapter/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { isLastMileCode, keepAgentAfterClearance, lmParcelStage } from './status.js';

export const PROVIDER = 'LM Parcel';
export const LM_PARCEL_BASE = 'https://www.lmparcel.com/route-soa/route/';

export function normalizeLmParcelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^[A-Z0-9]{5,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'LM Parcel needs a parcel reference');
  if (!isLmParcelReference(number)) throw new NoHistoryError(PROVIDER, 'The guest lookup does not support this reference', { reason: 'unsupported_reference' });
  return number;
}

function text(value: unknown, limit = 1000): string {
  if (typeof value !== 'string' || value.length > limit) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid tracking field');
  return clean(value, limit);
}

function identity(value: unknown): string { return normalizeTrackingNumber(text(value, 64)); }
function empty(value: unknown): boolean { return value === undefined || value === null || value === ''; }

function envelope(payload: unknown): unknown[] {
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'LM Parcel returned no tracking envelope');
  if (typeof payload.code !== 'string' && typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'LM Parcel returned no response code');
  if ([429, '429'].includes(payload.code)) throw new RateLimitedError(PROVIDER);
  if ([401, 403, '401', '403'].includes(payload.code)) throw new ChallengeError(PROVIDER, 'LM Parcel refused public tracking');
  if (payload.code !== 0 && payload.code !== '0') throw new IndeterminateError(PROVIDER, 'LM Parcel did not complete the lookup');
  if (payload.success !== true || payload.error != null || payload.errors != null || !Array.isArray(payload.data)) throw new SchemaError(PROVIDER, 'LM Parcel returned a mixed tracking envelope');
  return payload.data as unknown[];
}

/** The one-item search must bind its query before either absence or a details request. */
export function parseLmParcelSummary(payload: unknown, raw: string): JsonObject {
  const number = normalizeLmParcelNumber(raw), rows = envelope(payload);
  if (rows.length !== 1 || !isRecord(rows[0]) || identity(rows[0].searchNo) !== number) throw new SchemaError(PROVIDER, 'LM Parcel returned another requested reference');
  const row = rows[0];
  if (row.status === 1) {
    if (row.waybillNo === null && row.originTime === 0 && row.occurTime === 0
      && ['originCountry', 'targetCountry', 'routeType', 'routeContent', 'occurCountry', 'occurAddr'].every(key => row[key] === null)
      && ['channelId', 'channelCode',
        'requestMessage', 'responseMessage', 'pullTrackSource', 'trackSourceDesc'].every(key => empty(row[key]))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'LM Parcel returned a mixed absence record');
  }
  if (identity(row.waybillNo) !== number || ![2, 3, 4, 5].includes(row.status as number)) throw new SchemaError(PROVIDER, 'LM Parcel returned an unbound parcel');
  return row;
}

/**
 * What the bound search says of the parcel for recognition: the wall clock of its newest scan, which
 * the search gives without the row's offset, and whether it was delivered.
 */
export function lmParcelSummaryActivity(row: JsonObject): Pick<Recognition, 'lastActivityLocal' | 'finished'> {
  const local = typeof row.occurTime === 'number' && row.occurTime > 0 ? clock(row.occurTime, null).local_time : undefined;
  return { ...(local ? { lastActivityLocal: local } : {}), ...(row.status === 4 ? { finished: true } : {}) };
}

function code(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 99999) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid scan code');
  return String(value);
}

function clock(value: unknown, rawZone: unknown, country?: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid scan clock');
  // The API encodes facility wall digits as a China-clock epoch. The row's offset
  // belongs to those digits, not to that epoch (confirmed against the delivering carrier).
  const decoded = DateTime.fromMillis(value, { zone: 'Asia/Shanghai' });
  if (!decoded.isValid || decoded.year < 2000 || decoded.year > 2100) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid scan date');
  const wall = decoded.toFormat("yyyy-MM-dd'T'HH:mm:ss");
  // The first scans in China can come without their offset.
  const zone = !empty(rawZone) ? text(rawZone, 64) : country === 'CN' ? '+08:00' : '';
  if (/^[+-]\d{2}:\d{2}$/.test(zone)) {
    if (!/^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(zone) || /^[+-]14:(?!00)/.test(zone)) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid scan offset');
    const instant = explicitOffsetTime(wall + zone);
    if (!instant) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid scan offset');
    return { time: instant.iso };
  }
  return { local_time: wall };
}

function staged(providerCode: string, description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = lmParcelStage(providerCode, description);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const classified = isLastMileCode(providerCode) ? classifyWording(description) : undefined;
  return classified && classified.source !== 'none' ? { stage: classified.stage, stage_source: classified.source } : {};
}

function wording(row: JsonObject, references: Set<string>): string {
  const raw = text(row.routeContent);
  if (row.routeType === 430) {
    const match = /^Last mile,\s*tracking number\s+([A-Z0-9]{5,40})\s*$/i.exec(raw);
    if (!match || !/\d/.test(match[1]!)) throw new SchemaError(PROVIDER, 'LM Parcel returned an invalid last-mile reference');
    references.add(normalizeTrackingNumber(match[1]!));
    return 'Last mile tracking number assigned';
  }
  // Neither a link nor the coordinates where the courier stood.
  const value = raw.split(/https?:\/\//i, 1)[0]!.replace(COORDINATES, '').trim();
  if (!value || /[<>]/.test(value)) throw new SchemaError(PROVIDER, 'LM Parcel returned no logistics description');
  return value;
}

const COORDINATES = /\s*\bposition\s*[:：]\s*-?\d{1,3}\.\d+\s*[,;]\s*-?\d{1,3}\.\d+/gi;
// Who took the parcel, as a delivery's words can say.
const SIGNER = /(?:\b(?:signed|received)\s+by\s*[:：]?|签收人\s*[:：]?)\s*([^,.;，。；]+)/i;

function location(row: JsonObject): string {
  if (empty(row.occurAddr)) return '';
  const value = text(row.occurAddr, 250).replace(/[ ,]+$/, '').trim();
  return /[<>@]|https?:/i.test(value) ? '' : value;
}

// The search can write the newest scan's clock to the millisecond while the history keeps it to the second.
function second(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? Math.floor(value / 1000) : undefined;
}

export function parseLmParcel(summaryPayload: unknown, detailsPayload: unknown, raw: string): CarrierResult {
  const number = normalizeLmParcelNumber(raw), summary = parseLmParcelSummary(summaryPayload, number), rows = envelope(detailsPayload);
  if (rows.length > 500) throw new SchemaError(PROVIDER, 'LM Parcel returned too many scans');
  if (!rows.length) throw new NoHistoryError(PROVIDER, 'LM Parcel returned no dated history');
  const references = new Set<string>(), seen = new Set<string>(), events: CarrierEvent[] = [];
  const summaryEvents = new Set<string>(), summarySecond = second(summary.occurTime);
  for (const row of rows) {
    if (!isRecord(row) || identity(row.waybillNo) !== number) throw new SchemaError(PROVIDER, 'LM Parcel returned another parcel in its history');
    const providerCode = code(row.routeType), description = wording(row, references), place = location(row);
    const event: CarrierEvent = { ...clock(row.occurTime, row.timeZone, row.occurCountry), description, provider_code: providerCode,
      ...(place ? { location: place } : {}), ...staged(providerCode, description) };
    const key = JSON.stringify(event);
    if (row.routeType === summary.routeType && summarySecond !== undefined && second(row.occurTime) === summarySecond) summaryEvents.add(key);
    if (!seen.has(key)) { seen.add(key); events.push(event); }
  }
  if (!summaryEvents.size) throw new SchemaError(PROVIDER, 'LM Parcel returned a summary outside its history');
  // Correcting the clocks can change the raw order across the ocean. A local
  // clock without an offset cannot be placed among instants, so keep source order then.
  if (events.every(event => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const newest = events[0]!, summaryIsNewest = summaryEvents.has(JSON.stringify(newest));
  keepAgentAfterClearance(events);
  const stage = newest.stage as Stage | undefined;
  // A stage the shared rules read from the words is no statement of the carrier's.
  if (summaryIsNewest && stage && !newest.stage_source?.startsWith('wording:')
    && ((summary.status === 4 && stage !== 'delivered') || (summary.status !== 4 && stage === 'delivered'))) {
    throw new SchemaError(PROVIDER, 'LM Parcel returned contradictory delivery states');
  }
  const origin = countryCode(empty(summary.originCountry) ? '' : text(summary.originCountry, 100));
  const destination = countryCode(empty(summary.targetCountry) ? '' : text(summary.targetCountry, 100));
  references.delete(number);
  const partner = references.size === 1 ? [...references][0] : undefined;
  const signer = stage === 'delivered' ? clean(SIGNER.exec(newest.description!)?.[1], 120) : '';
  return { status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source } : {}),
    provider_code: newest.provider_code, last_status_text: newest.description, last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}), expected_delivery: null,
    ...(origin ? { origin_country: origin } : {}), ...(destination ? { destination_country: destination } : {}),
    ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}),
    ...(partner ? { delivery_tracking_number: partner } : {}), ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100) };
}
