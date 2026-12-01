/**
 * Super Parcel Track's tracker at track-sp.com. Its detail page, `/tracking/detail?tracking_num=<number>`,
 * embeds the query it signs for the number (`requestData`, with the page's hash `njrm`). The page posts
 * that query to `from_us_site_need_config.html`, which answers the order's config, or `Not Found` for a
 * number the tracker does not hold, then posts the config to `ajaxTracking.html`, which answers the rows.
 */
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { isoTime } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Super Parcel Track';
// A history is a few kilobytes; the detail page about fifteen.
export const SUPER_PARCEL_MAX_BYTES = 256 * 1024;
// SP and sixteen digits, as the tracker holds its parcels.
const NUMBER = /^SP\d{16}$/;
const QUERY = /let requestData = (\{[^\n]*?\});/;
const HASH = /^[0-9a-f]{32}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf/i;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

/**
 * No wording of Super Parcel Track's own: its rows are English and staged by the shared wording rules, and a row
 * they do not read has no stage.
 */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** The delivery carriers the tracker names in `lastMileDetail.carrier`, by the catalog id that tracks them. */
export const SUPER_PARCEL_PARTNERS: Readonly<Record<string, string>> = { DEDPD: 'dpd-de' };
/** The zone of each delivery carrier's scans, which the tracker relays on its wall clock. */
const PARTNER_ZONES: Readonly<Record<string, string>> = { 'dpd-de': 'Europe/Berlin' };
const HANDOVER = /^delivered to local carrier$/i;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;

/** A Super Parcel Track number; anything else is a number its tracker is not asked for. */
export function normalizeSuperParcelNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Super Parcel Track numbers are SP and sixteen digits');
  return number;
}

function text(value: unknown, maxLength = 500): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid field`);
  return cleanScalar(value, maxLength);
}

/** The query the detail page signs for the number, which the config lookup takes back unchanged. */
export function readSuperParcelQuery(html: string, number: string): Record<string, unknown> {
  const match = QUERY.exec(html);
  if (!match) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a detail page without its query`);
  }
  let query: unknown;
  try {
    query = JSON.parse(match[1]!);
  } catch (cause) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid query`, { cause });
  }
  if (!isRecord(query) || query.tracking_num !== number || typeof query.njrm !== 'string' || !HASH.test(query.njrm)
    || !Object.values(query).every((value) => typeof value === 'string'
      || (Array.isArray(value) && value.length <= 10 && value.every((item) => typeof item === 'string')))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid query`);
  }
  return query;
}

/** An object as jQuery posts it: `name[key]=value`, an array's items as `name[key][]`. */
export function formFields(name: string, value: Record<string, unknown>): URLSearchParams {
  const scalar = (item: unknown): string => (typeof item === 'string' || typeof item === 'number' ? String(item) : '');
  const form = new URLSearchParams();
  for (const [key, item] of Object.entries(value)) {
    if (Array.isArray(item)) for (const entry of item) form.append(`${name}[${key}][]`, scalar(entry));
    else form.append(`${name}[${key}]`, scalar(item));
  }
  return form;
}

/**
 * The config lookup's reply: the order's config, whose `ao_sp0_waybillnumber` is the parcel's number and
 * whose `way_bill_number` is the order's other number, or `Not Found` for a number the tracker does not hold.
 * Any other refusal, such as one for a query the page did not sign, is inconclusive.
 */
export function readSuperParcelConfig(payload: unknown, number: string): Record<string, unknown> {
  if (!isRecord(payload) || typeof payload.error !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid config`);
  if (payload.error !== 0) {
    if (payload.error === 1 && payload.msg === 'Not Found') throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const config = payload.returnedConfig;
  if (!isRecord(config) || !text(config.way_bill_number, 64) || !text(config.logistics_id, 32)
    || !Object.values(config).every((value) => value === null || typeof value === 'string' || typeof value === 'number')) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid config`);
  }
  const numbers = [config.ao_sp0_waybillnumber, config.way_bill_number].map((value) => normalizeTrackingNumber(text(value, 64)));
  if (!numbers.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  return config;
}

/** The delivery carrier's number, when the tracker names a carrier the catalog tracks and the number is one of its own. */
function handoff(detail: unknown): { delivery_carrier: string; delivery_tracking_number: string } | null {
  if (!isRecord(detail)) return null;
  const label = text(detail.carrier, 32).toUpperCase();
  const partner = Object.hasOwn(SUPER_PARCEL_PARTNERS, label) ? SUPER_PARCEL_PARTNERS[label]! : undefined;
  const raw = normalizeTrackingNumber(text(detail.num, 64));
  // DPD's tracking takes the fourteen digits, without the check character a label adds.
  const number = partner === 'dpd-de' ? dpdParcelNumber(raw) : raw;
  if (!partner || !number || !/^[A-Z0-9]{4,40}$/.test(number)) return null;
  return (detectCarrierMatch(number).candidates as string[]).includes(partner)
    ? { delivery_carrier: partner, delivery_tracking_number: number } : null;
}

/**
 * The rows lookup's reply for the order's config. Rows carry a Unix time and English words, no place, and
 * come newest first but for a slip, so they are put back in order. The origin, the status label and the
 * translation field are not read.
 */
export function parseSuperParcelTracking(payload: unknown, number: string, config: Record<string, unknown>, readAt = Date.now()): CarrierResult {
  if (!isRecord(payload) || typeof payload.error !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (payload.error !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the history`);
  const result = payload.finalRes;
  if (!isRecord(result) || !Array.isArray(result.trackingList)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (result.trackingList.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const partner = handoff(result.lastMileDetail);
  // The delivery carrier's scans, listed above the hand-over row, keep that carrier's wall clock but are stamped
  // as if it were Shanghai's: DPD Germany's round at eight in the morning comes as eight in Shanghai, seven hours
  // early in winter. They are read again in the delivery carrier's zone.
  const zone = partner ? PARTNER_ZONES[partner.delivery_carrier] : undefined;
  const relayed = zone ? result.trackingList.findIndex((row) => isRecord(row) && typeof row.msg === 'string' && HANDOVER.test(row.msg.trim())) : -1;

  const seen = new Set<string>();
  const rows: { at: number; event: CarrierEvent }[] = [];
  for (const [index, row] of result.trackingList.entries()) {
    if (!isRecord(row) || !Number.isSafeInteger(row.timeint) || (row.timeint as number) <= 0) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const stamped = (row.timeint as number) * 1000;
    const rezoned = index < relayed ? isoTime(new Date(stamped + SHANGHAI_OFFSET_MS).toISOString().slice(0, 19), zone!) : null;
    const at = rezoned?.timestamp ?? stamped;
    const description = text(row.msg);
    // A row dated after the read is not a scan yet.
    if (!description || at > readAt) continue;
    const key = `${at} ${description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    rows.push({ at, event: {
      time: rezoned?.iso ?? new Date(at).toISOString().replace('.000Z', 'Z'),
      description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}),
    } });
  }
  if (!rows.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      ...(partner ? { deliveryCarrier: partner.delivery_carrier, deliveryTrackingNumber: partner.delivery_tracking_number } : {}) });
  }
  const events = rows.sort((a, b) => b.at - a.at).map(({ event }) => event);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const parcel = normalizeTrackingNumber(text(config.ao_sp0_waybillnumber, 64));
  const country = text(result.country_destination, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(stage === 'delivered' && lead!.time ? { delivered_at: lead!.time } : {}),
    ...(parcel !== number && NUMBER.test(parcel) ? { canonical_tracking_number: parcel } : {}),
    ...partner,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
