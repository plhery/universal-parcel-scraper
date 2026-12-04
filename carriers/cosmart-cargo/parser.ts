import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const CARRIER = 'cosmart-cargo';
export const PROVIDER = 'Cosmart Cargo';
export const COSMART_MAX_BYTES = 1024 * 1024;

// The page sends what is typed, a job, reference, transfer, delivery or FBA number: 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional; or a day alone.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
// The fields of a job the page shows as its numbers.
const NUMBER_FIELDS = ['jobNo', 'refno', 'transferNo', 'deliveryExpressNo', 'fbaNo'] as const;
const MAX_ROWS = 300;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');
const key = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Cosmart number, upper case and without spaces. */
export function normalizeCosmartNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? key(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, or its day when the row gives no time. The system writes no zone. */
function wallClock(value: unknown): string {
  const parts = CLOCK.exec(text(value, 40));
  const day = parts && Number(parts[1]) > 2000 ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day || Number(parts[4] ?? 0) > 23 || Number(parts[5] ?? 0) > 59 || Number(parts[6] ?? 0) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  return parts[4] === undefined ? day : `${day}T${pad(parts[4])}:${parts[5]}:${parts[6] ?? '00'}`;
}

/** Each field may hold several numbers, separated as the system writes them. */
const holds = (job: Record<string, unknown>, number: string) => NUMBER_FIELDS
  .some((field) => text(job[field], 400).split(/[,，;；/\s]+/u).some((value) => value && key(value) === number));

function rows(value: unknown, label: string): Record<string, unknown>[] {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length > MAX_ROWS || !list.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid ${label}`);
  return list;
}

/**
 * A `queryTraceInfoCondition` reply. An empty `result` is the page's "no tracking information"; otherwise `result`
 * lists the jobs the system matched, and only the job that names the whole number asked in one of its number fields
 * is read. Its tracking rows (`bizTraceVos`) and its containers' rail stops (`railTraceVos`) keep their wall
 * clocks, newest first, and are staged by the shared wording rules.
 */
export function parseCosmart(payload: unknown, raw: string): CarrierResult {
  const number = normalizeCosmartNumber(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.success || payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const jobs = payload.result;
  if (!Array.isArray(jobs) || jobs.length > 50 || !jobs.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid jobs`);
  if (!jobs.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no job under this number`);
  const job = jobs.find((item) => holds(item, number));
  if (!job) throw new IndeterminateError(CARRIER, `${PROVIDER} answered without the number asked`);

  const found: { index: number; local: string; description: string; location?: string }[] = [];
  rows(job.bizTraceVos, 'rows').forEach((row, index) => {
    const status = [text(row.traceName, 300), text(row.traceNameEng, 300)].filter(Boolean)
      .filter((value, at, all) => all.indexOf(value) === at).join(' ');
    const remarks = text(row.remarks, 300);
    const description = status && remarks && remarks !== 'null' && remarks !== status ? `${status}: ${remarks}` : status || remarks;
    if (!description || !text(row.traceTime, 40)) return;
    const location = [row.cityName, row.districtName, row.postCode, row.ctryNameEng].map((part) => text(part, 80)).filter(Boolean).join(', ');
    found.push({ index, local: wallClock(row.traceTime), description, ...(location ? { location } : {}) });
  });
  rows(job.railTraceVos, 'containers').forEach((container) => {
    rows(container.traces, 'rail stops').forEach((stop, index) => {
      const description = text(stop.traceName, 300);
      if (!description || !text(stop.traceTime, 40)) return;
      found.push({ index: MAX_ROWS + index, local: wallClock(stop.traceTime), description });
    });
  });

  const seen = new Set<string>();
  const events: CarrierEvent[] = found
    .filter((row) => {
      const id = JSON.stringify([row.local, row.description, row.location]);
      return !seen.has(id) && Boolean(seen.add(id));
    })
    .sort((a, b) => b.local.localeCompare(a.local) || a.index - b.index)
    .map(({ local, description, location }) => {
      const worded = classifyWording(description, 'in_transit');
      return { local_time: local, description, ...(location ? { location } : {}),
        ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    });
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the job without a history`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
