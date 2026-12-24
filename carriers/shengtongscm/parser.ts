import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { shengtongStage, statusMap } from './status.js';

export const PROVIDER = 'Shengtong International';
export const CARRIER = 'shengtongscm';
// A waybill's reply is about 2 kB.
export const SHENGTONG_MAX_BYTES = 256 * 1024;
// ST, two digits and the eight-digit core on the public sample; the tracker also takes ST and the core, or the core.
const NUMBER = /^(?:ST(?:\d{2})?)?(\d{8})$/;
// "2026/10/23 8:52:36": a wall clock without a zone.
const CLOCK = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2}):(\d{2})$/;
const MAX_ROWS = 300;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// A signing scan's note: "签收人：派送签收(<name>)".
const SIGNED = /^签收人\s*[:：][^()（）]{0,40}[(（]\s*([^()（）\d]{1,60}?)\s*[)）]/u;
// The recipient, or a signature, without a name.
const NO_NAME = /^(?:本人|收件人|收货人|客户|已?签收|无)$/u;
// The note of the scan that makes the waybill: its weight, "12KG".
const WEIGHT = /^(\d{1,5}(?:\.\d{1,3})?)\s*KG$/i;
const PHONE = /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}-?\d{7,8}|\+?855\d{8,9})(?!\d)/u;

/** A waybill on Shengtong's tracker, without spaces or hyphens. */
export function normalizeShengtongNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Shengtong waybills are ST and ten digits, or their last eight digits');
  return number;
}

/** A reply that is not JSON: a browser check, else a changed route. */
export function notJson(body: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
}

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : '';

interface Read {
  readonly clock: string;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
}

/**
 * Shengtong's history for one waybill, newest first: the tracking page's `AllTrack/Track` reply, a JSON array of
 * scans oldest first, each with the waybill's eight-digit core, a wall clock without a zone, a scan type and a
 * place. The tracker keys on the core, so every row must carry the core of the number asked. Rows keep their wall
 * clock alone; a clock of midnight or of 59 minutes 59 seconds is a placeholder for a date, which the tracking
 * page shows as one, so such a row keeps its date only. A signing row's note names the signer, and the note of the
 * row that makes the waybill is its weight; any other note is left out.
 * An empty array is the tracker's answer for a waybill it does not know.
 */
export function parseShengtong(payload: unknown, raw: string): CarrierResult {
  const number = normalizeShengtongNumber(raw);
  const core = NUMBER.exec(number)![1]!;
  if (!Array.isArray(payload) || payload.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (!payload.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  const seen = new Set<string>();
  const read: Read[] = [];
  let signer = '', weight = 0;
  for (const [index, row] of payload.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const record = row as Record<string, unknown>;
    // Each row names the core it belongs to; a row for other digits is not this waybill's.
    if (text(record.BARCODE, 40) !== core) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    const type = text(record.SCAN_TYPE, 40);
    const clock = CLOCK.exec(text(record.SCAN_TIME, 40));
    if (!type || !clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const [, year, month, day, hour, minute, second] = clock as unknown as [string, string, string, string, string, string, string];
    const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const full = `${date}T${hour.padStart(2, '0')}:${minute}:${second}`;
    // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
    const checked = isoTime(full, 'UTC');
    if (!checked || checked.iso.slice(0, 19) !== full) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const placeholder = full.endsWith('T00:00:00') || full.endsWith(':59:59');
    const note = text(record.OUTREASON, 120);
    const name = SIGNED.exec(note)?.[1] ?? '';
    // The rows run oldest first: the last signature stands.
    if (type === '签收' && /\p{L}/u.test(name) && !NO_NAME.test(name)) signer = name;
    if (type === '制单') weight ||= Number(WEIGHT.exec(note)?.[1] ?? 0);
    // The place often repeats the scan type after it, as 金边仓 到柜.
    const named = text(record.SCAN_ORG_NAME, 80);
    const place = (named.endsWith(` ${type}`) ? named.slice(0, -type.length - 1) : named).trim();
    const location = place && !PHONE.test(place) ? place : '';
    const key = JSON.stringify([full, type, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = shengtongStage(type);
    read.push({ clock: full, tie: index, event: {
      local_time: placeholder ? date : full, ...(location ? { location } : {}), description: type, provider_code: type,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The rows run oldest first, a placeholder clock in its place among them; equal clocks keep the later row first.
  const events = read.sort((left, right) => right.clock.localeCompare(left.clock) || right.tie - left.tie).map((entry) => entry.event);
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
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    events,
  };
}
