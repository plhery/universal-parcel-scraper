/**
 * FUTA Express's tracking box on futaexpress.vn's home page. The box asks
 * `api.futaexpress.vn/bo-operation/f1/full-bill-by-code-public/<number>` without a login, which answers
 * `{status, data, message, error}`. The box draws `data` when its `bill_id` is not 0: the bill's number (`barcode`),
 * the sending and receiving offices (`from_department_name`, `to_department_name`), the parties' names and phones, and
 * a row for each package of `trackings` with four steps, each with its time: taken in (`create_time`), on its way
 * (`go_time`), arrived (`arrival_time`) and delivered (`receive_time`). A number FUTA Express does not hold answers
 * `bill_id` 0 with every field empty, which the box words as not found. A package's weight is in kilograms
 * (`product_weight`) and its size, in centimetres, follows its contents (`package_description`: "…, Kích thước: 30x20x10").
 * Phones, package contents, charges and delivery photos are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { mislabeledWallTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'FUTA Express';
export const FUTA_MAX_BYTES = 512 * 1024;
const MAX_PACKAGES = 100;
// The box takes any code; taken here as one number of 5 to 40 letters and digits with a digit, as FX and 13 digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// "2026-03-02T09:30:00Z", with or without its seconds, fraction, offset or T.
const CLOCK = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;
const EARLIEST = '2001-01-01';

/** The box's four steps, in its order, with the wording it gives each and the stage it says (statuses.json). */
const STEPS = [
  { field: 'create_time', wording: 'Tiếp nhận', stage: 'accepted', office: 'from_department_name' },
  { field: 'go_time', wording: 'Vận chuyển', stage: 'in_transit' },
  { field: 'arrival_time', wording: 'Đã đến nơi', stage: 'in_transit', office: 'to_department_name' },
  { field: 'receive_time', wording: 'Đã phát', stage: 'delivered' },
] as const satisfies readonly { field: string; wording: string; stage: Stage; office?: string }[];

// The size the box draws beside a package's contents, under a heading in centimetres.
const SIZE = /,\s*Kích thước:\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*$/iu;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A FUTA Express number, upper case and without spaces. */
export function normalizeFutaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/**
 * A step's wall clock, or null when the step has no time yet. The box shows a time's reading in UTC with no zone,
 * so a time labelled UTC or with an offset keeps that reading, and one without a label its own digits.
 */
function stepClock(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const raw = text(value, 40);
  const wall = CLOCK.test(raw) ? mislabeledWallTime(raw.replace(' ', 'T'))?.replace(/\.\d+$/, '') : undefined;
  if (!wall || wall < EARLIEST) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  return wall;
}

/** The bill's parties, service, weight and, for one package, its size. */
function details(bill: Record<string, unknown>, packages: readonly unknown[]): Partial<CarrierResult> {
  const rows = packages.filter(isRecord);
  const weights = rows.map((row) => row.product_weight);
  const weight = weights.length && weights.every((value): value is number => typeof value === 'number' && value > 0)
    ? Math.round(weights.reduce((sum, value) => sum + value, 0) * 1000) / 1000 : 0;
  const sides = rows.length === 1 ? SIZE.exec(text(rows[0]!.package_description, 500))?.slice(1).map(Number) ?? [] : [];
  const sender = text(bill.from_fullname, 120);
  const recipient = text(bill.to_fullname, 120);
  const address = text(bill.to_address_full, 300);
  const service = text(bill.service_type_name, 120);
  return { ...(sender ? { sender_name: sender } : {}), ...(recipient ? { receiver_name: recipient } : {}), ...(address ? { receiver_address: address } : {}),
    ...(service ? { service_name: service } : {}), ...(weight ? { weight_kg: weight } : {}),
    ...(sides.length && sides.every((side) => side > 0) ? { dimensions_text: `${sides.join(' × ')} cm` } : {}) };
}

/** The box's answer for one number: each package's steps newest first, on the clock the box shows. */
export function parseFutaReply(body: string, raw: string): CarrierResult {
  const number = normalizeFutaNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('status' in reply) || !('data' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== 200 || (reply.error !== null && reply.error !== undefined)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const bill = reply.data;
  if (!isRecord(bill) || typeof bill.bill_id !== 'number' || !Number.isInteger(bill.bill_id) || bill.bill_id < 0) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid bill`);
  }
  // The box calls a bill numbered 0 not found.
  if (bill.bill_id === 0) throw new NotFoundError(PROVIDER, `${PROVIDER} has no bill under this number`);
  const named = squeeze(text(bill.barcode, 64));
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const packages = bill.trackings ?? [];
  if (!Array.isArray(packages) || packages.length > MAX_PACKAGES) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid packages`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  // The box's step for each package with a time: 0 taken in, up to 3 delivered.
  const reached: number[] = [];
  for (const item of packages as unknown[]) {
    if (!isRecord(item)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid package`);
    let step = -1;
    STEPS.forEach(({ field, wording, ...rest }, index) => {
      const local = stepClock(item[field]);
      if (!local) return;
      step = index;
      const location = 'office' in rest ? text(bill[rest.office], 120) : '';
      const key = JSON.stringify([local, wording]);
      if (seen.has(key)) return;
      seen.add(key);
      kept.push({ index: kept.length, event: { local_time: local, description: wording, ...(location ? { location } : {}),
        stage: rest.stage, stage_source: 'carrier_map' } });
    });
    if (step >= 0) reached.push(step);
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; steps of one minute put the later step first.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || b.index - a.index);
  const events = kept.map(({ event }) => event);
  // The bill stands at the step its least advanced package has reached: delivered once every package is.
  const { wording, stage } = STEPS[Math.min(...reached)]!;
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    last_status_text: wording,
    last_update: null,
    last_update_local: events[0]!.local_time!,
    expected_delivery: null,
    ...details(bill, packages),
    events,
  };
}
