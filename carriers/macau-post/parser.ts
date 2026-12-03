/**
 * Macao Post's item inquiry page on ctt.gov.mo. Its script asks the JSONP service
 * `www.ctt.gov.mo/CTTServices/Service.asmx/GetRMTrace2JSON` with the number as `itemno`, the page's language as `opt`
 * and a `callback`, which answers `callback({message, result})`. An empty `message` is a found item: the page draws
 * the rows of each entry of `result` (`events`: `EventDescription`, `EventDate` as `/Date(milliseconds)/`, `Office`).
 * Any other `message` is shown in place of the rows; for a number the service does not hold it is "Item not found !".
 * The event codes the page leaves out (`EventCd`) are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { epochMillisTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Macao Post';
export const MACAU_MAX_BYTES = 512 * 1024;
/** The JSONP callback the adapter names; the reply must call it. */
export const MACAU_CALLBACK = 'cttTrack';
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;
// A UPU item number. The page asks the service only for those starting L, C, E, R or V.
const NUMBER = /^[CELRV][A-Z]\d{9}[A-Z]{2}$/;
const REPLY = new RegExp(String.raw`^\s*${MACAU_CALLBACK}\(\s*(\{[\s\S]*\})\s*\)\s*;?\s*$`);
// "/Date(1772415000000)/", as .NET writes an instant, with or without an offset after the milliseconds.
const NET_DATE = /^\/Date\((\d{10,14})(?:[+-]\d{4})?\)\/$/;
const EARLIEST = Date.UTC(2001, 0, 1);
// The service's message for a number it does not hold, in the page's English.
const UNKNOWN_ITEM = /^item not found\s*!?$/i;
// The page holds no list of event codes: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Macao Post item number, upper case and without spaces. */
export function normalizeMacauNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are UPU item numbers starting L, C, E, R or V`);
  }
  return number;
}

/** A row's instant from its `/Date(milliseconds)/`. */
function rowTime(value: unknown): { time: string; at: number } {
  const match = NET_DATE.exec(text(value, 40));
  const parsed = match ? epochMillisTime(match[1]) : null;
  if (!parsed || parsed.timestamp < EARLIEST) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return { time: parsed.iso, at: parsed.timestamp };
}

/** The item numbers an entry names, when it names any. */
function namedNumbers(item: unknown): string[] {
  const values = isRecord(item)
    ? Object.entries(item).filter(([key]) => /^(?:item|mail)_?(?:no|code|number|id)$/i.test(key)).map(([, value]) => value)
    : [item];
  return values.map((value) => squeeze(text(value, 64))).filter((value) => NUMBER.test(value));
}

/** The service's answer for one number: the rows of its entries newest first, as instants. */
export function parseMacauReply(body: string, raw: string): CarrierResult {
  const number = normalizeMacauNumber(raw);
  const wrapped = REPLY.exec(body.replace(/^\uFEFF/, ''));
  let reply: unknown;
  try {
    reply = wrapped ? JSON.parse(wrapped[1]!) : undefined;
  } catch {
    reply = undefined;
  }
  if (!isRecord(reply) || typeof reply.message !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSONP`);
  }
  const message = text(reply.message, 200);
  if (UNKNOWN_ITEM.test(message)) throw new NotFoundError(PROVIDER, `${PROVIDER} has no item under this number`);
  // The page shows any other message in place of the rows.
  if (message) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without rows: ${message}`);
  const entries = reply.result;
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!entries.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without an item`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const entry of entries as unknown[]) {
    if (!isRecord(entry) || !Array.isArray(entry.events) || entry.events.length > MAX_ROWS) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
    }
    // The page shows no number of its own; an entry that names one must name the number asked.
    const named = namedNumbers(entry.item);
    if (named.length && !named.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    for (const row of entry.events as unknown[]) {
      if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
      const description = text(row.EventDescription, 500);
      if (!description) continue;
      const { time, at } = rowTime(row.EventDate);
      const location = text(row.Office, 120);
      const key = JSON.stringify([time, description, location]);
      if (seen.has(key)) continue;
      seen.add(key);
      const worded = classifyWording(description, 'in_transit');
      kept.push({ at, index: kept.length, event: { time, description, ...(location ? { location } : {}),
        ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
    }
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one instant keep the order the service gives them in.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events,
  };
}
