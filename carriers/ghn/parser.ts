import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { EXPLICIT_OFFSET_PATTERN, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ghnStage, ghnWayBack, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'GHN';
/** GHN's scans and estimates come from its Vietnamese network. */
export const GHN_ZONE = 'Asia/Ho_Chi_Minh';
// A long history is a few dozen kilobytes.
export const GHN_MAX_BYTES = 512 * 1024;
// GHN's order codes: eight letters and digits today, a few older ones longer.
const CODE = /^[A-Z0-9]{6,20}$/;
// The refusals the page reads in `code_message`: the phone check, and the pass of its Turnstile check.
const PHONE_REFUSED = 'PHONE_VERIFY_FAIL';
const PHONE_MISSING = 'PHONE_VERIFY_REQUIRED';
const CAPTCHA = /^CAPTCHA_[A-Z_]{1,40}$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(?:\.\d{1,9})?$/;
// Seven digits in a row are a phone, which a staff member's note or an address can hold.
const PHONE = /\d(?:[\s().-]?\d){6}/u;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** The tracking page's label of each status code, for a scan that comes without its own. */
const LABELS: ReadonlyMap<string, string> = new Map((statuses.entries as readonly { code?: string; wording: string }[])
  .flatMap((entry) => (entry.code ? [[entry.code, entry.wording] as const] : [])));

/** An order code for GHN's tracker, in upper case, as the page sends it. */
export function normalizeGhnCode(raw: string): string {
  const code = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!CODE.test(code)) throw new InvalidInputError(PROVIDER, 'GHN order codes are six to twenty letters and digits');
  return code;
}

type Clock = Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> & { timestamp: number };

/**
 * A scan's `action_at`: an instant with the offset it states, or a wall clock GHN writes
 * without one, read in Vietnam, where its network is.
 */
function scanClock(value: unknown): Clock {
  const raw = clean(value, 64);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const instant = explicitOffsetTime(raw);
    if (instant && plausible(instant.iso)) return { time: instant.iso, timestamp: instant.timestamp };
  } else {
    const match = WALL_CLOCK.exec(raw);
    const local = match ? `${match[1]}T${match[2]}${match[3] ?? ':00'}` : '';
    const instant = local ? isoTime(local, GHN_ZONE) : null;
    if (instant && plausible(local)) {
      return { time: instant.iso, local_time: local, time_zone: GHN_ZONE, time_zone_basis: 'carrier', timestamp: instant.timestamp };
    }
  }
  throw new SchemaError(PROVIDER, 'GHN returned an invalid scan time');
}

function plausible(iso: string): boolean {
  const year = Number(iso.slice(0, 4));
  return year >= 2010 && year <= 2100;
}

/** Free text from GHN's staff, kept only when it holds no phone. */
function note(value: unknown, max: number): string {
  const text = clean(value, max);
  return text && !PHONE.test(text) ? text : '';
}

/**
 * One scan of `tracking_logs`: its status code and the label GHN gives it, the reason a failed
 * step states, and the post office's address. The staff member who scanned it is not read.
 */
function scan(row: Record<string, unknown>): { key: string; timestamp: number; event: CarrierEvent } {
  if (row.status !== undefined && row.status !== null && typeof row.status !== 'string') {
    throw new SchemaError(PROVIDER, 'GHN returned an invalid scan status');
  }
  const code = clean(row.status, 60);
  const label = clean(row.status_name, 120) || LABELS.get(code) || '';
  if (!label) throw new SchemaError(PROVIDER, 'GHN returned a scan without a status');
  const reason = note(row.reason, 160);
  const description = reason ? `${label}: ${reason}` : label;
  const { timestamp, ...clock } = scanClock(row.action_at);
  const location = note(isRecord(row.location) ? row.location.address : undefined, 200);
  const staged = ghnStage(code || null, label);
  const event: CarrierEvent = {
    ...clock,
    description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(ghnWayBack(code || null, label) ? { return_state: 'under_way' as const } : {}),
  };
  return { key: JSON.stringify([timestamp, code, description, location]), timestamp, event };
}

/** The estimate the page shows while the parcel is on its way: GHN's window, else its lead time. */
function estimate(order: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const window = isRecord(order.leadtime_order) ? order.leadtime_order : {};
  const end = isoTime(window.to_estimate_date, GHN_ZONE) ?? isoTime(order.leadtime, GHN_ZONE);
  if (!end || !plausible(end.iso)) return { expected_delivery: null };
  const start = isoTime(window.from_estimate_date, GHN_ZONE);
  return { expected_delivery: end.iso, ...(start && plausible(start.iso) && start.timestamp < end.timestamp ? { expected_delivery_from: start.iso } : {}) };
}

/** The refusal or failure a reply other than a success stands for. GHN answers an unknown code as it does wrong digits. */
export function ghnRefusal(payload: Record<string, unknown>): Error {
  const message = typeof payload.code_message === 'string' ? payload.code_message : '';
  if (message === PHONE_REFUSED) {
    return new InputRequiredError(PROVIDER, 'phoneDigits', 'GHN has no parcel for this order code and these phone digits',
      { reason: 'phone_digits_mismatch' });
  }
  if (message === PHONE_MISSING) return new SchemaError(PROVIDER, 'GHN did not take the phone digits');
  if (CAPTCHA.test(message)) return new ChallengeError(PROVIDER, 'GHN refused the browser verification', { reason: 'verification_refused' });
  return new IndeterminateError(PROVIDER, 'GHN did not complete the lookup');
}

/**
 * The reply of `tracking-logs` for one order code and the hash of its phone digits: code 200
 * with `order_info` and `tracking_logs` in `data`; otherwise code 400 and `code_message`.
 */
export function parseGhn(payload: unknown, raw: string): CarrierResult {
  const code = normalizeGhnCode(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'GHN returned an invalid envelope');
  if (payload.code !== 200) throw ghnRefusal(payload);
  const data = payload.data;
  if (!isRecord(data) || !isRecord(data.order_info)) throw new SchemaError(PROVIDER, 'GHN returned no order');
  const order = data.order_info;
  if (typeof order.order_code !== 'string' || normalizeTrackingNumber(order.order_code).toUpperCase() !== code) {
    throw new IndeterminateError(PROVIDER, 'GHN answered for another order');
  }
  const rows = data.tracking_logs ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'GHN returned invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'GHN returned an oversized history');

  const seen = new Set<string>();
  const scans: { timestamp: number; event: CarrierEvent }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'GHN returned an invalid scan');
    const parsed = scan(row);
    if (seen.has(parsed.key)) continue;
    seen.add(parsed.key);
    scans.push(parsed);
  }
  // Newest first, as the page lists them: it sorts the reply's order by time and reverses it.
  const newestFirst = scans.sort((a, b) => a.timestamp - b.timestamp).reverse().map(({ event }) => event);
  const orderStatus = clean(order.status, 60);
  const address = clean(order.to_address, 300);
  if (!newestFirst.length) {
    // An order without scans stands on its own status, which the page shows.
    const label = clean(order.status_name, 120) || LABELS.get(orderStatus) || '';
    const staged = label ? ghnStage(orderStatus || null, label) : null;
    if (!staged) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    const open = !['delivered', 'returned', 'exception'].includes(staged.stage);
    return {
      status: languageStageStatus(staged.stage), current_stage: staged.stage, current_stage_source: staged.source,
      ...(ghnWayBack(orderStatus || null, label) ? { return_state: 'under_way' as const } : {}),
      ...(orderStatus ? { provider_code: orderStatus } : {}), last_status_text: label, last_update: null,
      ...(address ? { receiver_address: address } : {}),
      ...(open ? estimate(order) : { expected_delivery: null }), summary_only: true, events: [],
    };
  }
  const newest = newestFirst[0]!;
  // A delivery stands only while no newer scan may have undone it, unless that scan moves nothing (`leadingScan`).
  const staged = leadingScan(newestFirst, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? staged!.time as string : null;
  const open = !stage || !['delivered', 'returned', 'exception'].includes(stage);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time,
    ...(open ? estimate(order) : { expected_delivery: null }),
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(address ? { receiver_address: address } : {}),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
