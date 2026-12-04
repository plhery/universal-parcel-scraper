import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const CARRIER = 'newpackets';
export const PROVIDER = 'NewPackets';
export const NEWPACKETS_MAX_BYTES = 512 * 1024;

// The page takes 5 to 50 letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,50}$/;
// "2026-05-30 01:46:17", with slashes or a "T", seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// The summary status the page reads as a number it holds nothing under.
const NOT_FOUND = 'NotFound';
const MAX_ROWS = 300;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A NewPackets tracking number, upper case and without spaces or hyphens. */
export function normalizeNewpacketsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} tracking numbers are 5 to 50 letters and digits`);
  return number;
}

function wallClock(value: unknown): string {
  const parts = CLOCK.exec(text(value, 30));
  const day = parts && Number(parts[1]) > 2000 ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day || Number(parts[4]) > 23 || Number(parts[5]) > 59 || Number(parts[6] ?? 0) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  return `${day}T${pad(parts[4]!)}:${parts[5]}:${parts[6] ?? '00'}`;
}

/**
 * A `select.html` reply for one number. The lookup answers each number asked with an entry naming it: one without
 * a summary (`bean`), or whose summary status is `NotFound`, and without rows is the page's "Not found". Rows keep
 * their wall clocks, newest first; the summary status gives the parcel's stage.
 */
export function parseNewpackets(payload: unknown, raw: string): CarrierResult {
  const number = normalizeNewpacketsNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== '0') throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  const entries = payload.data;
  if (!Array.isArray(entries) || entries.length > 50 || !entries.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid entries`);
  const entry = entries.find((item) => normalizeTrackingNumber(text(item.tracking_number, 80)) === number);
  if (!entry) throw new IndeterminateError(CARRIER, `${PROVIDER} answered without the number asked`);

  const bean = entry.bean === undefined || entry.bean === null ? null : entry.bean;
  if (bean !== null && !isRecord(bean)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid summary`);
  const rows = entry.detail ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const code = bean ? text(bean.tracking_status, 40) : '';
  if ((!bean || code === NOT_FOUND) && rows.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = rows
    .map((row, index) => ({ index, description: text(row.tracking_remark, 400), local: text(row.tracking_time, 30) ? wallClock(row.tracking_time) : '' }))
    .filter((row) => row.local && row.description)
    .filter((row) => {
      const key = `${row.local}|${row.description}`;
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .sort((a, b) => b.local.localeCompare(a.local) || a.index - b.index)
    .map(({ local, description }) => {
      const worded = classifyWording(description, 'in_transit');
      return { local_time: local, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    });
  if (!events.length) throw new NoHistoryError(CARRIER);

  // The summary status is the page's reading of the whole parcel; without one the newest worded row leads.
  const summary = code ? statusMap.stage(code, '') : undefined;
  const lead = summary ? undefined : leadingScan(events, statusMap);
  const stage = (summary ?? lead?.stage) as Stage | undefined;
  const latest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summary ? 'carrier_map' : lead!.stage_source } : {}),
    ...(code ? { provider_code: code } : {}),
    last_status_text: latest.description ?? null,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
