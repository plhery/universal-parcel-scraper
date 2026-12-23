import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { CXC_LABELS, cxcStage, statusMap } from './status.js';

export const PROVIDER = 'CXC Express';
export const CARRIER = 'cxc-express';
/** The firm sorts and delivers in Hong Kong, whose clock the tracker writes. */
export const CXC_ZONE = 'Asia/Hong_Kong';
// A waybill's rows are a few kilobytes.
export const CXC_MAX_BYTES = 256 * 1024;
// The picture is a 90 by 37 PNG of a few kilobytes, sent as a base64 data URL.
const MAX_PICTURE_CHARS = 40_000;

// Letters, digits and hyphens with a digit; the page sends whatever is typed between commas and spaces.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-11-20 14:05" or "2026-11-20 14:05:33": the page shows the date and the minute.
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const CODE = /^\d{1,2}$/;
// The tracker's answer codes: 1 and 3 carry the waybill, 5 is its "运单不存在" for a number it holds no waybill under,
// 4 a waybill not yet ordered, 6 a reference that names several waybills.
const FOUND = new Set([1, 3]);
const UNKNOWN = 5;
const WRONG_CODE = /驗證碼|验证码/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|acw_sc__v2|aliyun_waf|_waf_/i;
const MAX_ROWS = 300;

/** A number for CXC's tracker, upper case, without spaces. */
export function normalizeCxcNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'CXC Express waybills are 6 to 40 letters, digits and hyphens');
  return number;
}

/** The picture of a `GET /api/captcha/generate` reply, `{code: 1, data: {captchaId, image}}` with a PNG data URL. */
export function cxcPicture(body: string): { id: string; image: Uint8Array } {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a picture reply that is not JSON`, { cause });
  }
  if (isRecord(payload) && Number(payload.code) === 429) throw new RateLimitedError(PROVIDER);
  const data = isRecord(payload) && payload.code === 1 && isRecord(payload.data) ? payload.data : {};
  const id = typeof data.captchaId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(data.captchaId) ? data.captchaId : '';
  const match = typeof data.image === 'string' && data.image.length <= MAX_PICTURE_CHARS
    ? /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(data.image) : null;
  if (!id || !match) throw new SchemaError(PROVIDER, `${PROVIDER} returned no picture code`);
  return { id, image: Uint8Array.from(atob(match[1]!), (character) => character.charCodeAt(0)) };
}

interface Message { event: string; data: unknown }

/**
 * The messages of a `POST /api/track/order_track` reply: a stream of `event: track` messages, one per number, then
 * `event: done`, or a single `event: error`. A JSON object in its place is read as the page reads one: code 1 a
 * waybill, anything else an error.
 */
export function cxcMessages(body: string): Message[] {
  const text = body.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const parse = (data: string): unknown => {
    try {
      return JSON.parse(data);
    } catch (cause) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned a message that is not JSON`, { cause });
    }
  };
  if (text.startsWith('{')) {
    const data = parse(text);
    return [{ event: isRecord(data) && data.code === 1 ? 'track' : 'error', data }];
  }
  const messages: Message[] = [];
  for (const block of text.split(/\n{2,}/)) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length) messages.push({ event, data: parse(data.join('\n')) });
  }
  if (!messages.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned no tracking message`);
  return messages;
}

const infoOf = (data: unknown) => (isRecord(data) && typeof data.info === 'string' ? data.info : '');

/** Whether the reply refused the picture code: a misread or expired picture. */
export function cxcCodeRefused(body: string): boolean {
  try {
    return cxcMessages(body).some(({ event, data }) => event === 'error' && WRONG_CODE.test(infoOf(data)));
  } catch {
    return false;
  }
}

/** A row's wall clock, to the second; a time the calendar has not is a changed reply. */
function wallClock(value: unknown): string {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return local;
}

/**
 * The rows the page lists for an answer: `data.tracks`, else `data.forwardTracks`, else `data.returnTracks`; an older
 * answer keeps them in `info.info_plus` (or `tracks`, `forwardTracks`) of `info` or of the answer itself.
 */
function rowsOf(answer: Record<string, unknown>): unknown[] | null {
  const data = isRecord(answer.data) ? answer.data : {};
  for (const key of ['tracks', 'forwardTracks', 'returnTracks']) if (Array.isArray(data[key])) return data[key] as unknown[];
  const info = isRecord(answer.info) ? answer.info : answer;
  for (const key of ['info_plus', 'tracks', 'forwardTracks']) if (Array.isArray(info[key])) return info[key] as unknown[];
  return null;
}

function eventsOf(rows: readonly unknown[], readAt: number): CarrierEvent[] {
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const seen = new Set<string>();
  const read: { local: string; index: number; event: CarrierEvent }[] = [];
  for (const [index, row] of rows.entries()) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.scanDate ?? row.date ?? row.scanTime);
    const rawCode = row.scanTypeCode ?? row.scanTypecode ?? row.status;
    if (rawCode != null && typeof rawCode !== 'string' && typeof rawCode !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row code`);
    const code = rawCode == null ? '' : String(rawCode).trim();
    if (code && !CODE.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row code`);
    const written = typeof row.scanType === 'string' && row.scanType.trim() ? row.scanType
      : typeof row.description === 'string' ? row.description : '';
    // A row without words takes the label the page gives its code.
    const description = clean(written, 300) || (code ? CXC_LABELS.get(code) ?? '' : '');
    if (!description) continue;
    const key = JSON.stringify([local, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const time = isoTime(local, CXC_ZONE);
    const staged = cxcStage(code, description);
    read.push({ local, index, event: {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: CXC_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  // Newest first, as the page sorts them; rows of one minute keep the reply's order.
  return read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : left.index - right.index))
    .map((row) => row.event);
}

const sameNumber = (value: unknown) => (typeof value === 'string' ? value.toUpperCase().replace(/\s+/gu, '') : '');

/**
 * One waybill's history from a tracking reply. The answer read is the `track` message whose `orderCode` (or
 * `data.orderCode`) is the number asked. Its code 5 is the tracker's answer for a number it holds no waybill under.
 */
export function parseCxcReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeCxcNumber(raw);
  const messages = cxcMessages(body);
  const failure = messages.find(({ event }) => event === 'error');
  if (failure) {
    const code = isRecord(failure.data) ? Number(failure.data.code) : NaN;
    if (code === 429) throw new RateLimitedError(PROVIDER);
    if (WRONG_CODE.test(infoOf(failure.data))) throw new ChallengeError(PROVIDER, `${PROVIDER} refused the picture code`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const answers = messages.filter(({ event }) => event === 'track').map(({ data }) => data);
  if (!answers.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid answer`);
  const named = (answers as Record<string, unknown>[]).filter((answer) =>
    sameNumber(answer.orderCode) === number || (isRecord(answer.data) && sameNumber(answer.data.orderCode) === number));
  if (named.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} answered for numbers that are not the one asked`);
  const answer = named[0]!;
  const code = Number(answer.code);
  if (code === UNKNOWN) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  if (code === 429) throw new RateLimitedError(PROVIDER);
  if (!FOUND.has(code)) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not show the waybill (code ${Number.isFinite(code) ? code : '?'})`);
  const rows = rowsOf(answer);
  if (!rows) throw new SchemaError(PROVIDER, `${PROVIDER} returned a waybill without its rows`);
  const events = eventsOf(rows, readAt);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
