/**
 * 生生物流's tracking box on ashsh.cn. The page posts `WaybillNumber=<number>&Type=ashsh` to its order system,
 * `oms.ashsh.com.cn/index.php?r=api/logisticscomapi/waybill-number-search`, which answers `{Code, Msg}` for a number
 * it does not hold and `{Code: 200, Body}` otherwise. The page draws each waybill of `Body` with its rows in `List`,
 * newest first: each row's state (`OperationType`), time (`Date`) and wording (`Msg`).
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Shengsheng Logistics';
export const SHENGSHENG_MAX_BYTES = 512 * 1024;
const MAX_WAYBILLS = 20;
const MAX_ROWS = 300;
// The page sends the number as typed and splits several on commas; taken here as one of 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-12 15:20:00", seconds optional, as the page's script reads it.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
// The service's code for a number it does not hold, with its wording.
const NOT_HELD_CODE = 1002;
const NOT_HELD = /未找到该运单/;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A 生生物流 waybill number, upper case and without spaces. */
export function normalizeShengshengNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock; the reply gives no zone. */
function clock(value: unknown): string {
  const match = CLOCK.exec(text(value, 32));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The order system's reply for one number: the waybill's rows newest first, on their wall clocks. */
export function parseShengshengReply(body: string, raw: string): CarrierResult {
  const number = normalizeShengshengNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('Code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = Number(reply.Code);
  if (code === NOT_HELD_CODE && NOT_HELD.test(text(reply.Msg, 200))) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  }
  // The page draws only code 200 and shows any other answer's message.
  if (code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const waybills = reply.Body;
  if (!Array.isArray(waybills) || waybills.length > MAX_WAYBILLS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid waybills`);
  if (!waybills.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
  // The reply heads each waybill with its number; only the number asked is read.
  const waybill = waybills.find((entry) => squeeze(text(entry.WaybillNumber, 64)) === number);
  if (!waybill) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not answer for this number`);
  const rows = waybill.List ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; state: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const state = text(row.OperationType, 120);
    const wording = text(row.Msg, 500);
    const description = wording || state;
    if (!description) continue;
    const local = clock(row.Date);
    const key = JSON.stringify([local, state, wording]);
    if (seen.has(key)) continue;
    seen.add(key);
    const byState = state ? classifyWording(state, 'in_transit') : undefined;
    const worded = byState && byState.source !== 'none' ? byState : classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, state, event: { local_time: local, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // A waybill the system holds with no row yet: the page shows its message or 暂无物流信息.
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = kept[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    // The page heads the waybill with its latest row's state.
    last_status_text: latest.state || latest.event.description!,
    last_update: null,
    last_update_local: latest.event.local_time!,
    expected_delivery: null,
    events,
  };
}
