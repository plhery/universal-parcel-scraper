/**
 * Yousheng International Express's tracker. The tracking dialog on yoseus.com asks
 * `www.yoseus.com/api/me/get_express?order_no=` and lists `data.list`, a row per scan with its time (`time`)
 * and its wording (`status`). The service answers `code` 1 when it looked the number up; for a number it does
 * not hold, `data` carries its own `code` -1 and 没有此单号, "no such number". The reply does not repeat the
 * number.
 *
 * The dialog shows a scan's time as it comes, so a time without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { zebraSentence, zebraSigner, zebraWording } from '../360zebra/parser.js';

export const PROVIDER = 'Yousheng International Express';
export const YOSEUS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The Chinese courier's rows, relayed after customs, open with their city in brackets: "[<city>]快件到达…".
const PLACE = /^\[([^[\]]{0,40})\]\s*/u;
// The service's words for a number it does not hold.
const NOT_FOUND = /没有此单号|查无|不存在|not\s+found|no\s+such/i;

/** Yousheng's scans are free text, in Chinese or English, without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A Yousheng number, upper case and without spaces, as the tracking dialog sends it. */
export function normalizeYoseusNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/**
 * The scans for one number, newest first, staged by their wording. A scan keeps its sentences without the
 * clauses that name or reach a person: Yousheng's own rows give its staff's phones, and the Chinese courier's
 * rows it relays name the courier and the signer. A row left with nothing else is skipped.
 */
export function parseYoseusReply(body: string, raw: string): CarrierResult {
  normalizeYoseusNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The dialog shows the service's message whenever `code` is 0.
  if (reply.code !== 1 && reply.code !== '1') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const data = reply.data;
  if (!isRecord(data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  if (data.list === undefined || data.list === null) {
    if (Number(data.code) < 0 && NOT_FOUND.test(text(data.message ?? data.msg, 200))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  const scans = data.list;
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const status = text(scan.status, 300);
    const placed = PLACE.exec(status);
    const sentence = placed ? status.slice(placed[0].length) : status;
    const description = zebraSentence(sentence);
    if (!description) continue;
    const when = readClock(scan.time);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(zebraWording(sentence), 'in_transit');
    events.push({ ...when, ...(placed?.[1]?.trim() ? { location: placed[1].trim() } : {}), description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, by instant or wall clock as each scan gives it; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  // A row that only names a person or a phone moves nothing.
  const lead = leadingScan(events.filter((event) => zebraWording(event.description!)), statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? zebraSigner(lead!.description!) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...relayedFields(events, stage),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
