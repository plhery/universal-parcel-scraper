/**
 * Line-1 Logistics' Air Cargo Tracking page on line-1.com.au. The page asks `air.line-1.com/api/track?no=<number>`
 * for each number. A shipment answers HTTP 200 with `{status, parcelNo, trackingNo, brandType, city, traces}`; the page
 * draws the status, the numbers, the brand, the city after an arrow and each trace as `[time] description`. Any other
 * answer carries `{error}`, which the page prints beside the number: HTTP 404 with "未找到该单号，请核对后重试" for a
 * number the service does not hold, HTTP 400 with "请输入完整单号" for one too short to look up. The brand, the second
 * number and the city are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Line-1 Logistics';
export const LINE_ONE_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes one number per line; taken here as 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds, a fraction and an offset optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/i;
// The service's answers about the number itself.
const NOT_FOUND = '未找到该单号，请核对后重试';
const INCOMPLETE = '请输入完整单号';
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A Line-1 number, upper case and without spaces. */
export function normalizeLineOneNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A trace's clock: an instant when it carries an offset, else its wall clock, which the page writes without a zone. */
function traceClock(value: unknown): { wall: string; time?: string } {
  const match = CLOCK.exec(text(value, 40));
  const fail = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid trace time`);
  if (!match) throw fail();
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) throw fail();
  const wall = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
  if (!match[7]) return { wall };
  const time = explicitOffsetTime(`${wall}${match[7].toUpperCase()}`)?.iso;
  if (!time) throw fail();
  return { wall, time };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    return undefined;
  }
}

/** The service's answer for one number, with the HTTP status it came with: the traces newest first. */
export function parseLineOneReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeLineOneNumber(raw);
  const reply = parseJson(body);
  if (httpStatus !== 200) {
    const error = isRecord(reply) ? text(reply.error, 200) : '';
    // Only the service's own error names the number; any other page means the route moved.
    if (!error) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: httpStatus });
    if (httpStatus === 404 && error === NOT_FOUND) throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment under this number`);
    if (httpStatus === 400 && error === INCOMPLETE) throw new InvalidInputError(PROVIDER, `${PROVIDER} asks for a complete number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`, { status: httpStatus });
  }
  if (reply === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if ('error' in reply) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!['status', 'parcelNo', 'trackingNo', 'traces'].some((key) => key in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows the shipment's numbers; a reply that names one must name the number asked.
  const named = [reply.parcelNo, reply.trackingNo].map((value) => squeeze(text(value, 64))).filter(Boolean);
  if (named.length && !named.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = reply.traces ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid traces`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; wall: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid trace`);
    const description = text(row.description, 500);
    if (!description) continue;
    const { wall, time } = traceClock(row.time);
    const key = JSON.stringify([wall, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, wall, event: { ...(time ? { time } : { local_time: wall }), description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // Newest first; traces of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.wall.localeCompare(a.wall) || a.index - b.index);
  const events = kept.map(({ event }) => event);

  // The status the page shows above the traces is the firm's own word on the shipment; the traces stage it otherwise.
  const status = text(reply.status, 120);
  const stated = status ? classifyWording(status, 'in_transit') : undefined;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = (stated && stated.source !== 'none' ? stated.stage : lead?.stage) as Stage | undefined;
  const source = stated && stated.source !== 'none' ? stated.source : lead?.stage_source;
  const summary = { status: stage ? languageStageStatus(stage) : 'unknown' as const,
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}) };
  if (!events.length) {
    if (!status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    return { ...summary, last_status_text: status, last_update: null, expected_delivery: null, summary_only: true, events: [] };
  }
  const latest = events[0]!;
  return {
    ...summary,
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    events,
  };
}
