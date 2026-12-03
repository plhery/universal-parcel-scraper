/**
 * CARRY FLAP's tracker. The page at tracking.carry-flap.com asks
 * `api.carry-flap.com/v3/historyStatusInfo/getDataList?invoiceNumbers=<numbers>` and draws a row per number
 * (`invoiceNo`) with its `statusList`: each status's code (`status`), time (`createDatetime`) and office
 * (`officeShortName`). It keeps only the statuses its customer list names, shows each by that list's label,
 * and drops a status that repeats the one before it unless it is a parcel taken back (持戻り). A row
 * without statuses reads 送り状番号未登録, "invoice number not registered".
 *
 * The tracker gives times without an offset, in Japan's single zone; the scans keep their wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { carryFlapLabel, carryFlapShows, carryFlapStage, statusMap } from './status.js';

export const PROVIDER = 'carry-flap';
export const CARRY_FLAP_MAX_BYTES = 256 * 1024;
const MAX_STATUSES = 200;
// The page takes half-width digits only; no public page gives a length.
const NUMBER = /^\d{6,20}$/;
// "2026-03-10 08:31:55", the page's own split on ":" and "-".
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d+)?$/;
// The codes the status list files under 持戻り, taken back to the office: the page keeps each, even repeated.
const TAKEN_BACK = new Set(['absent_vote_letter', 'absent_vote_not_voted', 'day_off_before_acceptance', 'unknown_address']);

/** A CARRY FLAP inquiry number, in half-width digits without spaces or hyphens. */
export function normalizeCarryFlapNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'CARRY FLAP inquiry numbers are 6 to 20 digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

function clockOf(value: unknown): string {
  const parts = CLOCK.exec(text(value, 40));
  const date = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  return parts && date ? `${date}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}` : invalid('CARRY FLAP returned an invalid status time');
}

/** The row for one number, its statuses as the page draws them, newest first. */
export function parseCarryFlapReply(body: string, raw: string): CarrierResult {
  const number = normalizeCarryFlapNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'CARRY FLAP returned a reply that is not JSON', { cause: error });
  }
  if (!isRecord(reply)) return invalid('CARRY FLAP returned an invalid reply');
  // The page reads a reply only with code 200 and success; any other answer is a failed lookup.
  if (reply.code !== 200 || reply.success !== true) throw new IndeterminateError(PROVIDER, 'CARRY FLAP could not look the number up');
  if (!Array.isArray(reply.data)) return invalid('CARRY FLAP returned a reply without its rows');
  const row: unknown = (reply.data as unknown[]).find((item) => isRecord(item) && text(item.invoiceNo, 64).normalize('NFKC').replace(/[\s-]+/gu, '') === number);
  if (!isRecord(row)) throw new IndeterminateError(PROVIDER, 'CARRY FLAP answered for another number');
  const list = row.statusList;
  // The page's own "invoice number not registered".
  if (list === null || list === undefined || (Array.isArray(list) && list.length === 0)) throw new NotFoundError(PROVIDER);
  if (!Array.isArray(list) || list.length > MAX_STATUSES) return invalid('CARRY FLAP returned an invalid list of statuses');

  const shown: { code: string; local_time: string; location: string; index: number }[] = [];
  list.forEach((item, index) => {
    if (!isRecord(item)) return invalid('CARRY FLAP returned an invalid status');
    const code = text(item.status, 60);
    if (!/^[a-z][a-z0-9_]{0,59}$/.test(code)) return invalid('CARRY FLAP returned an invalid status code');
    const local_time = clockOf(item.createDatetime);
    if (!carryFlapShows(code)) return;
    if (shown.length && shown.at(-1)!.code === code && !TAKEN_BACK.has(code)) return;
    shown.push({ code, local_time, location: text(item.officeShortName, 80), index });
  });
  if (shown.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const events: (CarrierEvent & { local_time: string })[] = shown
    .sort((a, b) => b.local_time.localeCompare(a.local_time) || b.index - a.index)
    .map(({ code, local_time, location }) => {
      const stage = carryFlapStage(code);
      return { local_time, description: carryFlapLabel(code)!, provider_code: code, ...(location ? { location } : {}),
        ...(stage ? { stage, stage_source: 'carrier_map' as const } : {}) };
    });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: latest.provider_code!,
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    events,
  };
}
