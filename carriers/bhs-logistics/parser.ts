/**
 * BHS Logistics' tracker. The tracking page at bhslogistics.dk reads a waybill from
 * `n.tntbhstrans.dk/api/tracktrace/<number>`, which answers the waybill's latest status as JSON: the
 * number (`freightNo`), a status code and wording (`statusCode`, `statusText`) with its time (`statusDate`),
 * the recipient (`unloadName`), a reference and the unloading date. A number it does not hold gets HTTP 404
 * with an empty body; a waybill without a status yet has a null status.
 *
 * The page reads the status time with `new Date()` and shows it on the reader's clock, so a time with an
 * offset is an instant and one without it the wall clock the tracker wrote.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'BHS Logistics';
// A waybill's reply is a few hundred bytes.
export const BHS_MAX_BYTES = 64 * 1024;
// BHS publishes no layout for its waybill numbers: 4 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// "2026-03-14T10:32:05Z", with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/** A BHS waybill number, upper case and without spaces. */
export function normalizeBhsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybill numbers are 4 to 40 letters and digits`);
  return number;
}

/** The status time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(clean(value, 40));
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
 * The waybill's reply: its latest status as one dated scan, staged by the shared wording rules, and
 * the recipient. The reference stays out, and the unloading date is only named until the delivery.
 */
export function parseBhsReply(body: string, raw: string): CarrierResult {
  const number = normalizeBhsNumber(raw);
  let waybill: unknown;
  try {
    waybill = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(waybill) || !('statusText' in waybill)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
  const echoed = cleanScalar(waybill.freightNo, 64).toUpperCase().replace(/\s+/gu, '');
  if (!echoed) throw new SchemaError(PROVIDER, `${PROVIDER} returned a waybill without its number`);
  if (echoed !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  for (const field of ['statusText', 'statusCode', 'statusDate'] as const) {
    const value = waybill[field] ?? null;
    if (value !== null && typeof value !== 'string' && !(field === 'statusCode' && typeof value === 'number')) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    }
  }
  const description = clean(waybill.statusText, 300);
  if (!description) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const dated = waybill.statusDate ?? null;
  const when = dated === null ? null : readClock(dated);
  if (dated !== null && !when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const code = cleanScalar(waybill.statusCode, 40);
  const worded = classifyWording(description, 'in_transit');
  const staged = worded.source !== 'none';
  const recipient = clean(waybill.unloadName, 160);
  const summary = {
    status: staged ? languageStageStatus(worded.stage) : 'unknown' as const,
    ...(staged ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
    last_status_text: description,
    expected_delivery: null,
    ...(recipient ? { receiver_name: recipient } : {}),
    ...unreadEstimates({ unloadDate: worded.stage === 'delivered' ? null : waybill.unloadDate }),
  };
  // A status the page shows without a date ("Ikke angivet") is the waybill's state, not a scan.
  if (!when) return { ...summary, ...(code ? { provider_code: code } : {}), last_update: null, summary_only: true, events: [] };
  const event: CarrierEvent = { ...when, description, ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: worded.stage, stage_source: worded.source } : {}) };
  return {
    ...summary,
    last_update: event.time ?? null,
    ...(event.local_time ? { last_update_local: event.local_time } : {}),
    // The tracker gives the latest status alone; the waybill's earlier scans are missing.
    history_truncated: true,
    events: [event],
  };
}
