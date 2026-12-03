/**
 * Union Express's waybill inquiry. The inquiry page at szlhyt.com posts its form's `order_sn` to `/api/queryTracks`,
 * which answers `{ code, msg, data }`. With `code` 1 the page reads the scans in `data.trackItems` (`time`,
 * `description`, `location`) and the time each leg took in `data.timeCost`; an empty list is its "nothing found"
 * answer, and a number it holds nothing for gets `data` with `timeCost` alone. Another `code` is a refusal, such as
 * 请输入单号！ for an empty number.
 *
 * The page shows a scan's time as it comes, `2024-12-10 15:53:32` in its example history, without a zone: the
 * scans at the origin warehouse and those of the US delivery carrier keep their own wall clocks.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, unionExpressStage } from './status.js';

export const PROVIDER = 'Union Express';
export const UNION_EXPRESS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// Union Express publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2024-12-10 15:53:32" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// A place names something: the example history gives `1` as the place of its flight notes.
const PLACE = /\p{L}/u;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Union Express number, upper case and without spaces, as the inquiry form sends it. */
export function normalizeUnionExpressNumber(raw: string): string {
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

/** The inquiry's answer: the scans newest first, staged by Union Express's wording and the shared rules. */
export function parseUnionExpressReply(body: string): CarrierResult {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!isRecord(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid answer`);
  const scans = reply.data.trackItems ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  // The page words an empty list 抱歉，我们没有找到您要查找的内容 ("nothing found"); an unknown number has no list.
  if (!scans.length) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.description, 300);
    if (!description) continue;
    const when = readClock(scan.time);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const place = text(scan.location, 160);
    const location = PLACE.test(place) ? place : '';
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = unionExpressStage(description);
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page lists them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
