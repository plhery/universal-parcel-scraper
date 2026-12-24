/**
 * AC Logistics' tracker. The tracking page at www.sz-ac56.com/tracking.html asks
 * `global.sz-ac56.com/tms-track/tracking/query` for its numbers, which answers code 200 with a row per
 * shipment it holds: the job number (`jobNo`), its references (`referenceNo`, `refNo`), its
 * destination (`englishDestination`, a country) and its scans (`trackingInfoList`), each with a
 * wall clock (`scanDatetime`), a place (`location`) and words
 * (`remark`). A number it does not hold gets no rows.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'AC Logistics';
// A number's reply is a few kilobytes.
export const AOCHEN_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 20;
const MAX_SCANS = 300;
// A job or reference number: 4 to 40 letters, digits, hyphens and underscores, with a digit.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,40}$/;
// "2025-12-04 17:11:00", with dashes or slashes, seconds optional.
const CLOCK = /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/** No wording of the firm's own: its scans are staged by the shared wording rules, and a scan they do not read has no stage. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An AC Logistics job or reference number, upper case and without spaces. */
export function normalizeAochenNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

/** A scan's wall clock, as the tracker writes it. */
function scanClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** Whether a row names the number as its job number or one of its references. */
const namesNumber = (row: Record<string, unknown>, number: string) =>
  [row.jobNo, row.referenceNo, row.refNo].some((value) => typeof value === 'string' && squeeze(value) === number);

/**
 * The reply for one number: the row that names it as its job number or a reference, with its scans
 * staged by the shared wording rules. A reply whose rows name other numbers says nothing of this one.
 */
export function parseAochenReply(body: string, raw: string): CarrierResult {
  const number = normalizeAochenNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (payload.data !== null && (!Array.isArray(payload.data) || payload.data.length > MAX_ROWS)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of shipments`);
  }
  const rows = payload.data ?? [];
  if (!rows.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const row = rows.find((candidate) => namesNumber(candidate, number));
  if (!row) throw new NotFoundError(PROVIDER);
  const scans = row.trackingInfoList ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.remark, 300);
    if (!description) continue;
    const local_time = scanClock(scan.scanDatetime);
    const location = text(scan.location, 120);
    const key = JSON.stringify([local_time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);

  // Newest first; scans on the same clock keep the tracker's order.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const destination = countryCode(row.englishDestination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}
