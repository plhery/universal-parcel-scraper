import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { lqfastWording } from '../anjiexin56/lqfast.js';
import { ikyiStage, statusMap } from './status.js';

export const PROVIDER = 'Kuaiyi Logistics';
export const CARRIER = 'ikyi';
/** The clock of the firm, which works from Shanghai. */
export const IKYI_ZONE = 'Asia/Shanghai';
// The public sample's reply is under a kilobyte.
export const IKYI_MAX_BYTES = 256 * 1024;

// Letters and digits with a digit, as the waybill numbers (S and ten digits on the example).
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
const MAX_ROWS = 300;
// A row's wall clock as the service writes it, 2023-08-26 17:08.
const CLOCK = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// The truck and driver a loading row names after its wording, 配载运单,车辆…,司机:…: the wording stops before them.
const VEHICLE = /[，,；;\s]*(?:车辆|车牌号?|司机|驾驶员)/u;
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|安全威胁|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/** A Kuaiyi waybill number, without spaces or hyphens. */
export function normalizeIkyiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Kuaiyi Logistics waybill numbers are five to thirty letters and digits');
  return number;
}

/** The reply's JSON. A bot check in its place is a challenge, anything else a changed reply. */
export function ikyiJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Kuaiyi Logistics answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, 'Kuaiyi Logistics returned a reply that is not JSON', { cause });
  }
}

const pad = (digits: string | undefined) => (digits ?? '0').padStart(2, '0');

/** A row's wall clock to the second; a time the calendar has not is a changed reply. */
function wallClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const local = match ? `${match[1]}-${pad(match[2])}-${pad(match[3])}T${pad(match[4])}:${match[5]}:${pad(match[6])}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, 'Kuaiyi Logistics returned an invalid scan time');
  return local;
}

/** A row's wording without the truck, the driver, a signer or a phone it may name. */
export function ikyiWording(remark: string): { description: string; location?: string } {
  const truck = VEHICLE.exec(remark);
  return lqfastWording(truck ? remark.slice(0, truck.index) : remark);
}

/**
 * Reads the service's reply for one number, `{IsSuccess, Message, StatusCode, Data: {Tracks}}`, each
 * row a wall clock (`OperationOn`) and a wording (`Remark`), newest first. `IsSuccess` with no row is
 * the answer for a number the firm holds no waybill under: the tracking page shows 查无记录 for it. A
 * refusal settles nothing. The reply does not repeat the number.
 */
export function parseIkyi(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  normalizeIkyiNumber(raw);
  if (!isRecord(payload) || typeof payload.IsSuccess !== 'boolean') throw new SchemaError(PROVIDER, 'Kuaiyi Logistics returned an invalid reply');
  if (!payload.IsSuccess) {
    const message = typeof payload.Message === 'string' ? clean(payload.Message, 120) : '';
    throw new IndeterminateError(PROVIDER, `Kuaiyi Logistics refused the lookup${message ? `: ${message}` : ''}`);
  }
  const rows = isRecord(payload.Data) ? payload.Data.Tracks : undefined;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Kuaiyi Logistics returned a reply without its tracking rows');
  if (!rows.length) throw new NotFoundError(PROVIDER, 'Kuaiyi Logistics has no waybill under this number');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Kuaiyi Logistics returned an oversized history');
  const seen = new Set<string>();
  const scans: { local: string; index: number; event: CarrierEvent }[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row) || (row.Remark !== null && row.Remark !== undefined && typeof row.Remark !== 'string')) {
      throw new SchemaError(PROVIDER, 'Kuaiyi Logistics returned an invalid row');
    }
    const local = wallClock(row.OperationOn);
    const sentence = typeof row.Remark === 'string' ? row.Remark.slice(0, 2000) : '';
    const { description, location } = ikyiWording(sentence);
    if (!description) continue;
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const time = isoTime(local, IKYI_ZONE);
    const staged = ikyiStage(description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: IKYI_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    sentences.set(event, sentence);
    scans.push({ local, index, event });
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'Kuaiyi Logistics lists the waybill without a row', { reason: 'listed' });
  // Newest first; rows at one clock keep the reply's order, which lists the newest first.
  const events = scans.sort((a, b) => (a.local < b.local ? 1 : a.local > b.local ? -1 : a.index - b.index)).map(({ event }) => event);
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
