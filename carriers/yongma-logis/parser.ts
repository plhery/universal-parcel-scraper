/**
 * Yongma Logis's tracking window, `ylis.yongmalogis.co.kr/cmm/modalDeliveryCargoTrace.do?ordno=<number>`, which the
 * home page's waybill box opens. Once loaded, the window posts `{ord_dt, owr_cd, ord_no, owr_ord_no, call_type}` as
 * JSON to `/task/cmm/modalDeliveryCargoTrace/selectDeliveryCargoTrace.do`, the number as `owr_ord_no` and the rest
 * empty. The service answers four lists. The window draws `resultList1` as rows (`YMD`, `CENTER_NAME`, `SEND_STATUS`
 * and the staff member's `PHONE`), lights one of five steps by the first `resultList2` entry's `DELI_STS_CD` and writes
 * that entry's fields into a form (sender, recipient and their addresses, the waybill `OWR_ORD_NO`, quantities, centre,
 * vehicle, driver and phone), lists the goods of `resultList3` and the failed deliveries of `resultList4` (`ODR_NO`,
 * `NDLVY_RESN_NM`, `NDLVY_DTM`). With all four lists empty it says it found nothing for the number: only that is not
 * found. The adapter reads the rows, the status code, the waybill, the failed deliveries and the order's people.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Yongma Logis';
export const YONGMA_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The home page's box sends whatever is typed; taken here as 6 to 30 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,30}$/;
// "2026-03-10 15:30:00", with dots or slashes, a T, or without seconds or a time; or "20260310153000" and its shorter forms.
const CLOCK = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?)?$/;
const PACKED = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/;

/** The window's five steps as it labels them, with the stage each gives. */
const STEPS: readonly (readonly [string, Stage])[] = [
  ['인수', 'accepted'],
  ['HUB', 'in_transit'],
  ['배송 DC', 'in_transit'],
  ['배송중', 'out_for_delivery'],
  ['배송완료', 'delivered'],
];
const STEP_STAGES: ReadonlyMap<string, Stage> = new Map(STEPS.map(([label, stage]) => [label.replace(/\s+/gu, ''), stage]));

/**
 * The status codes the window's script sorts into its steps, by the step's index. It lights the last step for a
 * cancellation too, 700 and 701, and opens the cancellation's details: the cancelled goods' arrival back at the
 * logistics centre and the warehouse.
 */
const CODE_STEPS: ReadonlyMap<string, number> = new Map([['100', 0], ['200', 1], ['300', 2], ['350', 2], ['400', 2], ['401', 2],
  ['500', 3], ['550', 3], ['560', 3], ['600', 4]]);
const CANCELLED: ReadonlySet<string> = new Set(['700', '701']);

/** The step and stage of a status code, if the window's script sorts it. */
export function yongmaCodeStage(code: unknown): { step: string; stage: Stage } | undefined {
  const key = cleanScalar(code, 10);
  if (CANCELLED.has(key)) return { step: '취소', stage: 'returned' };
  const step = CODE_STEPS.get(key);
  return step === undefined ? undefined : { step: STEPS[step]![0], stage: STEPS[step]![1] };
}

/** The stage of a row worded as one of the window's steps, spaces aside. */
export function yongmaStepStage(wording: string): Stage | undefined {
  return STEP_STAGES.get(wording.replace(/\s+/gu, '').toUpperCase());
}

const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

// The window writes "-" for a missing value.
const text = (value: unknown, max: number) => {
  const written = cleanScalar(value, max);
  return written === '-' ? '' : written;
};
const pad = (value: string | undefined) => (value ?? '0').padStart(2, '0');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const bare = (value: string) => squeeze(value).replace(/-/g, '');

/** A Yongma Logis waybill, upper case and without spaces. */
export function normalizeYongmaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 30 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The window writes no zone; a date alone is that day at midnight. */
function wallClock(value: unknown): string {
  const written = text(value, 40);
  const match = CLOCK.exec(written) ?? PACKED.exec(written);
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0)) as
    [number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour
    || minute > 59 || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2])}-${pad(match[3])}T${pad(match[4])}:${pad(match[5])}:${pad(match[6])}`;
}

/** One of the answer's four lists, which the window reads as lists. */
function list(reply: Record<string, unknown>, key: string): unknown[] {
  const value = reply[key];
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${key}`);
  return value;
}

/** The order's people: the sender, the recipient and their address, and the driver once the parcel is on their round. Masked values are none. */
function people(entry: Record<string, unknown> | undefined, stage: Stage | undefined): Partial<CarrierResult> {
  const read = (key: string, max: number) => {
    const written = text(entry?.[key], max);
    return written.includes('*') ? '' : written;
  };
  const [sender, recipient, address] = [read('OWR_NM', 120), read('STOP_NM', 120), read('ADRES', 300)];
  const onRound = stage === 'out_for_delivery' || stage === 'failed_attempt' || stage === 'delivered';
  const [name, phone] = onRound ? [read('DRV_NM', 80), read('MPNO', 40)] : ['', ''];
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(name ? { courier_name: name, ...(phone ? { courier_phone: phone } : {}) } : {}),
  };
}

/** The service's answer for one waybill: its rows and failed deliveries newest first, on their wall clocks. */
export function parseYongmaReply(body: string, raw: string): CarrierResult {
  const number = normalizeYongmaNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const [rows, orders, goods, misses] = ['resultList1', 'resultList2', 'resultList3', 'resultList4'].map((key) => list(reply, key)) as
    [unknown[], unknown[], unknown[], unknown[]];
  if (!rows.length && !orders.length && !goods.length && !misses.length) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} found nothing under this number`);
  }
  const entry: unknown = orders[0];
  if (entry !== undefined && !isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  // The window shows the waybill of the order; one that names another number is not this parcel.
  const named = entry ? text(entry.OWR_ORD_NO, 64) : '';
  if (named && bare(named) !== bare(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  const keep = (event: CarrierEvent) => {
    const key = JSON.stringify([event.local_time, event.description, event.location ?? '']);
    if (seen.has(key)) return;
    seen.add(key);
    kept.push({ event, index: kept.length });
  };
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.SEND_STATUS, 300);
    // A row without a status or a date says nothing that can be placed among the others.
    if (!description || !text(row.YMD, 40)) continue;
    const location = text(row.CENTER_NAME, 120);
    const step = yongmaStepStage(description);
    const worded = step ? { stage: step, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    keep({ local_time: wallClock(row.YMD), description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  const listed = kept.length;
  for (const miss of misses) {
    if (!isRecord(miss)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid failed delivery`);
    const reason = text(miss.NDLVY_RESN_NM, 200);
    if (!text(miss.NDLVY_DTM, 40)) continue;
    const attempt = text(miss.ODR_NO, 4);
    // Written as the window writes it: "1차 미배송" is the first delivery that did not happen.
    const description = `${/^\d{1,3}$/.test(attempt) ? `${attempt}차 ` : ''}미배송${reason ? `: ${reason}` : ''}`;
    keep({ local_time: wallClock(miss.NDLVY_DTM), description, stage: 'failed_attempt', stage_source: 'carrier_map' });
  }
  const coded = entry ? yongmaCodeStage(entry.DELI_STS_CD) : undefined;
  if (!kept.length) {
    // An order without rows stands on its status code, when the window's script sorts it.
    if (!coded) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    return { status: languageStageStatus(coded.stage), current_stage: coded.stage, current_stage_source: 'carrier_map',
      last_status_text: coded.step, last_update: null, expected_delivery: null, ...people(entry, coded.stage), summary_only: true, events: [] };
  }
  // Newest first. Rows of one clock follow the direction the list runs in: oldest first unless its first row is newer
  // than its last. A failed delivery on a row's clock comes after the row.
  const newestFirst = listed > 1 && kept[0]!.event.local_time! > kept[listed - 1]!.event.local_time!;
  kept.sort((a, b) => {
    const byClock = b.event.local_time!.localeCompare(a.event.local_time!);
    if (byClock) return byClock;
    const missA = a.index >= listed;
    if (missA !== b.index >= listed) return missA ? -1 : 1;
    return newestFirst ? a.index - b.index : b.index - a.index;
  });
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  // The window lights the step for the order's status code; without a code it sorts, the rows set the stage.
  const lead = coded ? undefined : leadingScan(events, STATUS_MAP);
  const stage = coded?.stage ?? lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...people(entry, stage),
    events,
  };
}
