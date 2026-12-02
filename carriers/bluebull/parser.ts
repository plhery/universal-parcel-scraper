/**
 * BlueBull's tracker at www.bluebullcn.com. Its logistics query page posts each number, as the multipart
 * field `deliverySearch`, to `/web/logistics/search`, which answers `succ` true with code 200 and the
 * number's rows, newest first: a time (`logisticsTime`) and the row's words in English (`logisticsEng`)
 * and Chinese (`logisticsChn`). A number it does not hold gets no rows.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'BlueBull';
// A number's reply is a few kilobytes.
export const BLUEBULL_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// A logistics number: 4 to 40 letters, digits, hyphens and underscores, with a digit.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,40}$/;
// "2026-02-07 11:25:33", with dashes or slashes, seconds optional.
const CLOCK = /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** No wording of BlueBull's own: its rows are staged by the shared wording rules, and a row they do not read has no stage. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A BlueBull logistics number, upper case and without spaces. */
export function normalizeBlueBullNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

/** A row's time: an instant when the tracker gives epoch milliseconds, else the wall clock it writes. */
function rowTime(value: unknown): { time: string } | { local_time: string } {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    return { time: new Date(value).toISOString().replace('.000Z', 'Z') };
  }
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
}

/**
 * The reply for one number. Its rows give a time and words, English when given, else Chinese; they are
 * staged by the shared wording rules. The rows name no number: the reply is the number's because the
 * request asks for that number alone.
 */
export function parseBlueBullReply(body: string, raw: string): CarrierResult {
  normalizeBlueBullNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.succ !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.succ || payload.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (!payload.data.length) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const timed: { at: string; event: CarrierEvent }[] = [];
  for (const row of payload.data) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.logisticsEng, 300) || text(row.logisticsChn, 300);
    if (!description) continue;
    const when = rowTime(row.logisticsTime);
    const at = 'time' in when ? when.time : when.local_time;
    const key = JSON.stringify([at, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    timed.push({ at, event: { ...when, description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!timed.length) throw new NoHistoryError(PROVIDER);

  const events = timed.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).map(({ event }) => event);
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
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    events,
  };
}
