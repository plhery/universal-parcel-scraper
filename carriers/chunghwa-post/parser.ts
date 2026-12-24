import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, PlannedEvent } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone, locatePlace } from '../../places/index.js';
import { keepsZone } from '../../places/zones.js';
import { chunghwaPostReturnStage, chunghwaPostStage, EXPECTED_ARRIVAL, EXPORT_CANCELLED, EXPORTED } from './status.js';

export const PROVIDER = 'Chunghwa Post';
const TAIWAN = 'Asia/Taipei';
/**
 * What the official client shows beside a scan that stops the item: the reason of customs' hold, of a failed round, of a
 * hold at the outward office and of one more event (`X`), and what happens to the item next (後續處理方式).
 */
const REMARKS = [['REASON-E'], ['REASON-H', 'METHOD'], ['REASON-L', 'METHOD-L'], ['REASON-X', 'METHOD-X']] as const;
// The follow-up of an item that goes back: "退回寄件人".
const SENT_BACK = /^已?退(?:回|還|件|運)/u;
export const isSupportedChunghwaPostNumber = (number: string): boolean => /^(?:[CELR][A-Z]\d{9}[A-Z]{2}|(?:F[TZ]|U[CH])\d{9}TW)$/.test(number);
export function normalizeChunghwaPostNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!isSupportedChunghwaPostNumber(number)) {
    throw new InvalidInputError(PROVIDER, 'Chunghwa Post requires an international postal S10 number');
  }
  return number;
}

export function isChunghwaCaptchaFailure(payload: unknown): boolean {
  return Array.isArray(payload) && payload.some(row => isRecord(row) && isRecord(row.body) && row.body.cptCheck === false);
}

function text(row: Record<string, unknown>, key: string, max = 200): string {
  if (row[key] == null) return '';
  if (typeof row[key] !== 'string' || row[key].length > max) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan field');
  return clean(row[key], max);
}
function clock(value: unknown): string {
  if (typeof value === 'string' && /^\d{14}$/.test(value)) {
    const parsed = DateTime.fromFormat(value, 'yyyyMMddHHmmss', { zone: 'UTC' });
    if (parsed.isValid && parsed.toFormat('yyyyMMddHHmmss') === value) return parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
  }
  throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan clock');
}

/**
 * Whether Chunghwa Post's own branch made the scan. The official client reads a
 * branch code of digits or a `TW` office of exchange as one of its own
 * branches, and links another post's site for a scan made abroad.
 */
function ownBranch(row: Record<string, unknown>): boolean {
  const branch = typeof row.BRHNO === 'string' ? row.BRHNO.trim().slice(0, 6) : '';
  const abroad = row.POST_URL != null && (typeof row.POST_URL !== 'string' || row.POST_URL.trim() !== '');
  return /^(?:\d{6}|TW[A-Z]{4})$/.test(branch) && !abroad;
}

function instant(wall: string, zone: string): string | undefined {
  const placed = firstOccurrence(DateTime.fromISO(wall, { zone }));
  return placed.isValid ? placed.toUTC().toISO({ suppressMilliseconds: true }) ?? undefined : undefined;
}
/** A wall clock of Chunghwa Post's own branch: Taiwan keeps one zone, without daylight saving. */
const taiwanInstant = (wall: string): string | undefined => instant(wall, TAIWAN);

// An office of exchange by its UPU code: the country, its airport or city, and a letter ("USLAXA").
const EXCHANGE_OFFICE = /^([A-Z]{2})([A-Z]{3})[A-Z]$/;
const officeCode = (row: Record<string, unknown>) => EXCHANGE_OFFICE.exec(typeof row.BRHNO === 'string' ? row.BRHNO.trim() : '');

/**
 * The clock of a scan at another post's office of exchange, whose code names its airport. The scan's place says
 * the country alone, which leaves the United States, Canada or Australia between several clocks.
 */
function officeZone(row: Record<string, unknown>): string | null {
  const [, country, city] = officeCode(row) ?? [];
  const zone = city ? airportTimeZone(city) : null;
  return zone && keepsZone(country!, zone) ? zone : null;
}

// A scan in the destination country, whose office names it: "到達寄達國互換局", "到達寄達地互換局".
const AT_DESTINATION = /寄達[國地]/u;
// Where a scan at Chunghwa Post's own branch says the item goes, by the key of its title and that of the country. The
// title is "寄達國", or "目的地" for mainland China; the country of origin has a title and a key of its own.
const STATED_DESTINATION = [['NATION-C-TITLE', 'NATION-C'], ['NATION-TITLE', 'NATION-L'], ['NATION-A-TITLE', 'NATION-A']] as const;
const DESTINATION_TITLE = /^(?:寄達[國地]|目的地)$/u;
/**
 * Where a scan was made: Chunghwa Post's branch, or the country abroad with the town of its office of exchange, which the
 * reply names beside it, when the places list knows that town there.
 */
function scanPlace(row: Record<string, unknown>, own: boolean): string {
  const branch = text(row, 'BRHNAT', 100);
  const office = own ? '' : clean(row.EXCHAT, 60);
  const at = office && branch ? locatePlace(`${office}, ${branch}`) : null;
  return at?.precision === 'city' && at.country === locatePlace(branch)?.country ? `${office}, ${branch}` : branch;
}

/** A scan's reason and its follow-up. The follow-up of an item held for no reason at the outward office is only its next step. */
function remark(row: Record<string, unknown>): { words: string; sentBack: boolean } {
  for (const [reasonKey, methodKey] of REMARKS) {
    const reason = clean(row[reasonKey], 200);
    const method = methodKey && (reason || methodKey !== 'METHOD-L') ? clean(row[methodKey], 200) : '';
    if (reason || method) return { words: [reason, method].filter(Boolean).join('; '), sentBack: SENT_BACK.test(method) };
  }
  return { words: '', sentBack: false };
}

/** The day an exported item is to leave (預計離開原寄國日期), a step still to come while the export is the newest scan. */
function departure(row: Record<string, unknown>): PlannedEvent | null {
  const description = clean(row['FLDATE-TITLE'], 100);
  const day = DateTime.fromFormat(clean(row.FLDATE, 20), 'yyyyMMdd', { zone: 'UTC' });
  if (!description || text(row, 'STATUS') !== EXPORTED || !day.isValid || day.toFormat('yyyyMMdd') < text(row, 'DATIME', 20).slice(0, 8)) return null;
  return { local_time: day.toISODate(), description, stage: 'in_transit' };
}

/** The country a field names; the history stands without one, so a field of another type names none. */
const namedCountry = (value: unknown): string | null => locatePlace(clean(value, 100))?.country ?? null;

/** The destination country: that of the newest scan at an office there, else the one the newest scan to state it names. */
function destination(rows: readonly Record<string, unknown>[], own: readonly boolean[]): string | null {
  const at = rows.findIndex((row) => AT_DESTINATION.test(text(row, 'STATUS')));
  const reached = at < 0 ? null : own[at] ? 'TW' : officeCode(rows[at]!)?.[1] ?? namedCountry(rows[at]!.BRHNAT);
  if (reached) return reached;
  return rows.flatMap((row) => STATED_DESTINATION.map(([title, key]) => (DESTINATION_TITLE.test(clean(row[title], 20)) ? namedCountry(row[key]) : null)))
    .find(Boolean) ?? null;
}

/**
 * Once the export is cancelled (出口國際郵件交寄註銷), the item goes back to the sender, and the scans at
 * Chunghwa Post's own branches after it take their stage on the trip back (`chunghwaPostReturnStage`). A
 * fresh posting, an export or a scan abroad ends that leg. Events are newest first.
 */
function returnLeg(events: CarrierEvent[], own: boolean[]): void {
  let returning = false;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (!own[index] || event.stage === 'accepted' || event.description === EXPORTED) returning = false;
    else if (returning) {
      event.provider_leg = 'return';
      const stage = chunghwaPostReturnStage(event.stage);
      if (stage) Object.assign(event, { stage, stage_source: 'carrier_map' });
    }
    returning ||= event.description === EXPORT_CANCELLED;
  }
}

export function parseChunghwaPost(payload: unknown, raw: string): CarrierResult {
  return parseHistory(payload, raw, true);
}

/** The official mobile queryFromWebview flow does not use the web form's CAPTCHA verdict. */
export function parseChunghwaPostMobile(payload: unknown, raw: string): CarrierResult {
  const ends: unknown[] = Array.isArray(payload) ? payload.filter(row => isRecord(row) && isRecord(row.header)
    && row.header.OutputType === 'EndBracket') : [];
  const end = ends[0];
  if (ends.length !== 1 || !isRecord(end) || !isRecord(end.body) || end.body.result !== 'success') {
    throw new SchemaError(PROVIDER, 'Chunghwa Post did not complete the mobile query');
  }
  return parseHistory(payload, raw, false);
}

function parseHistory(payload: unknown, raw: string, requireCaptcha: boolean): CarrierResult {
  const number = normalizeChunghwaPostNumber(raw);
  if (!Array.isArray(payload) || !payload.length || payload.length > 4) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid envelope');
  if (requireCaptcha && isChunghwaCaptchaFailure(payload)) throw new ChallengeError(PROVIDER, 'Chunghwa Post rejected the text verification');
  const screens: Record<string, unknown>[] = [];
  for (const row of payload) {
    if (!isRecord(row) || !isRecord(row.header) || !isRecord(row.body)) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid message');
    if (row.header.OutputType === 'Message') {
      const message = text(row.body, 'msgData', 1000);
      const parts = message.split('|');
      if (parts[0]?.trim().toUpperCase() === number && parts[2] === 'Z993'
        && /資料不存在|Tracking is not available for this item/i.test(parts.slice(3).join('|'))) throw new NotFoundError(PROVIDER);
      if (/頻繁|too many|rate limit/i.test(message)) throw new RateLimitedError(PROVIDER);
      if (/驗證碼|captcha|session/i.test(message)) throw new ChallengeError(PROVIDER, 'Chunghwa Post refused verification');
      throw new IndeterminateError(PROVIDER, 'Chunghwa Post could not answer this lookup');
    }
    if (row.header.OutputType === 'Screen') screens.push(row.body);
  }
  if (screens.length !== 1) throw new SchemaError(PROVIDER, 'Chunghwa Post returned no unique tracking result');
  const body = screens[0]!;
  if (requireCaptcha ? body.cptCheck !== true : typeof body.cptCheck !== 'boolean') throw new SchemaError(PROVIDER, 'Chunghwa Post did not confirm verification');
  if (body.incorrectList != null && !Array.isArray(body.incorrectList)) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid validation result');
  if (Array.isArray(body.incorrectList) && body.incorrectList.length) throw new IndeterminateError(PROVIDER, 'Chunghwa Post cannot query this postal reference');
  const host = body.host_rs;
  if (host == null && Array.isArray(body.list)) return parseList(body.list, number);
  if (!isRecord(host) || host.Status !== 'S' || typeof host.MAILNO !== 'string' || host.MAILNO.trim().toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'Chunghwa Post did not return the requested item');
  }
  if (!Array.isArray(host.ITEM) || host.ITEM.length > 500) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid history');
  if (!host.ITEM.length) throw new NoHistoryError(PROVIDER);
  const own: boolean[] = [];
  const reasons = new Map<CarrierEvent, string>();
  const takers = new Map<CarrierEvent, string>();
  const events: CarrierEvent[] = host.ITEM.map((row: unknown) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan');
    const description = text(row, 'STATUS');
    const code = text(row, 'EVCODE', 8);
    if (!description || !/^[A-Z0-9]{1,8}$/.test(code)) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan status');
    const classified = chunghwaPostStage(description);
    const localTime = clock(row.DATIME);
    // A scan abroad is on that country's local clock, as the tracker's notes say: an office of exchange's, or its wall clock alone.
    own.push(ownBranch(row));
    const location = scanPlace(row, own.at(-1)!);
    const zone = own.at(-1) ? null : officeZone(row);
    const time = own.at(-1) ? taiwanInstant(localTime) : zone ? instant(localTime, zone) : undefined;
    const event: CarrierEvent = { ...(time ? { time } : {}), local_time: localTime, ...(time && zone ? { time_zone: zone, time_zone_basis: 'place' as const } : {}), description, provider_code: code, ...(location ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) };
    const { words, sentBack } = remark(row);
    if (words) reasons.set(event, words);
    if (sentBack) event.return_state = 'under_way';
    // Who signed for the item, on its delivery.
    const taker = clean(row.SIGNAME, 100);
    if (/\p{L}/u.test(taker)) takers.set(event, taker);
    return event;
  });
  returnLeg(events, own);
  for (const [event, reason] of reasons) event.description = `${event.description} (${reason})`;
  const bound = destination(host.ITEM as Record<string, unknown>[], own);
  const newest = events[0]!;
  const taker = newest.stage === 'delivered' ? takers.get(newest) : undefined;
  const planned = departure(host.ITEM[0] as Record<string, unknown>);
  const stage = newest.stage as Stage | undefined;
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source ?? 'carrier_map' } : {}),
    provider_code: newest.provider_code!, last_status_text: newest.description!, last_update: newest.time ?? null,
    last_update_local: newest.local_time!, expected_delivery: null, ...(bound ? { destination_country: bound } : {}), ...(taker ? { signed_by: taker } : {}),
    ...(planned ? { planned_events: [planned] } : {}), events: events.slice(0, 100),
    ...(events.length > 100 ? { history_truncated: true } : {}) };
}

/**
 * The shorter list the tracker answers UC letter post with: the item and its rows, newest first, each a status, a
 * country and a clock. A row in Taiwan, or naming no country, is dated on Taiwan's clock. A row naming another
 * country keeps its wall clock. A row without a clock, a step still to come, is left out, and the forecast
 * arrival in the destination country, which is no scan, is a planned step; both name that country.
 */
function parseList(list: unknown[], number: string): CarrierResult {
  if (list.length !== 1 || !isRecord(list[0]) || typeof list[0].mailno !== 'string' || list[0].mailno.trim().toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'Chunghwa Post did not return the requested item');
  }
  const rows = list[0].event;
  if (!Array.isArray(rows) || rows.length > 500) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid history');
  const events: CarrierEvent[] = [];
  const planned: PlannedEvent[] = [];
  let bound: string | null = null;
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan');
    const description = text(row, 'status');
    if (!description) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan status');
    if (AT_DESTINATION.test(description)) bound ??= namedCountry(row.dest);
    const written = text(row, 'proc_datetime', 40);
    if (!written) continue;
    const parsed = DateTime.fromFormat(written, 'yyyy/MM/dd HH:mm', { zone: 'UTC' });
    if (!parsed.isValid || parsed.toFormat('yyyy/MM/dd HH:mm') !== written) throw new SchemaError(PROVIDER, 'Chunghwa Post returned an invalid scan clock');
    const localTime = parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
    const location = text(row, 'dest', 100);
    if (description === EXPECTED_ARRIVAL) {
      planned.push({ local_time: localTime, description, ...(location ? { location } : {}), stage: 'in_transit' });
      continue;
    }
    const time = !location || location === '臺灣' ? taiwanInstant(localTime) : undefined;
    const classified = chunghwaPostStage(description);
    events.push({ ...(time ? { time } : {}), local_time: localTime, description, ...(location ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!, last_update: newest.time ?? null, last_update_local: newest.local_time!,
    expected_delivery: null, ...(bound ? { destination_country: bound } : {}), ...(planned.length ? { planned_events: planned } : {}),
    events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}) };
}
