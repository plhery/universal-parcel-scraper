/**
 * Kurly Next Mile's tracking page at www.kurlynextmile.com/information/invoice. The page asks
 * `dos-app-api.kurly.com/la-tms/tracker/nextmile/<number>`, which answers `{error_code, error_message, data}`. The page
 * draws `data`: the waybill (`invoice_no`), a progress rail of four steps lit by `level`, the destination office
 * (`office_name`) and the rows, oldest first (`trace_infos`: `date_time`, `location`, `status`). A number the service
 * does not hold leaves `data` null. A delivered row's `remark`, which the page does not show, is the delivery's note;
 * the office is not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Kurly Next Mile';
export const KURLY_NEXTMILE_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends the number as written; links carry Kurly's waybills with hyphens. Taken as 8 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{8,40}$/;
// "2026-03-04T10:20:30", with a space, without seconds, with a fraction or with an offset.
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// The page's example rows put the delivery driver's name in the place column.
const DRIVER = /^배송\s*기사/u;
// "배송기사 (FC홍길동)": the driver's name, after the letters of their depot.
const DRIVER_NAME = /^배송\s*기사\s*[(（:]?\s*[A-Z]{0,4}\s*(\p{Script=Hangul}{2,10})\s*[)）]?$/u;

// The page's progress rail: the step each level lights, with the stage it gives. Rows worded as a step take its stage.
const STEPS: readonly (readonly [string, Stage])[] = [
  ['집화', 'accepted'],
  ['TC도착', 'in_transit'],
  ['배송출발', 'out_for_delivery'],
  ['배송완료', 'delivered'],
];
const STEP_STAGES: ReadonlyMap<string, Stage> = new Map(STEPS);

/** The stage of the rail's step for a level, 1 to 4. */
export function kurlyLevelStage(level: unknown): Stage | undefined {
  // The page subtracts one from the level, so a level written as a string lights the same step.
  const value = typeof level === 'string' && /^\d$/.test(level.trim()) ? Number(level) : level;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= STEPS.length ? STEPS[value - 1]![1] : undefined;
}

/** The stage of a row worded as one of the rail's steps, spaces aside. */
export function kurlyStepStage(wording: string): Stage | undefined {
  return STEP_STAGES.get(wording.replace(/\s+/gu, '').toUpperCase());
}

const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const bare = (value: string) => squeeze(value).replace(/-/g, '');

/** A Kurly Next Mile waybill, upper case and without spaces. */
export function normalizeKurlyNextmileNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 8 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's clock: an instant when it carries an offset, else the wall clock the page shows. */
function clockOf(value: unknown): { time: string } | { local_time: string } {
  const match = CLOCK.exec(text(value, 40));
  const fail = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  if (!match) throw fail();
  const local = `${match[1]}T${match[2]}:${match[3] ?? '00'}`;
  const at = Date.parse(`${local}Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) throw fail();
  if (!match[4]) return { local_time: local };
  const time = explicitOffsetTime(`${local}${match[4].toUpperCase()}`);
  if (!time) throw fail();
  return { time: time.iso };
}

const instantOf = (event: CarrierEvent) => (event.time ? Date.parse(event.time) : Date.parse(`${event.local_time}Z`));

/** The service's answer for one waybill: its rows newest first. */
export function parseKurlyNextmileReply(body: string, raw: string): CarrierResult {
  const number = normalizeKurlyNextmileNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('error_code' in reply) || !('data' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.error_code !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (reply.data === null) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  const data = reply.data;
  if (!isRecord(data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
  // The page shows the waybill's number; one that names another number is not this parcel.
  const named = text(data.invoice_no, 64);
  if (named && bare(named) !== bare(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = data.trace_infos ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number; courier: NamedCourier; remark: string }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.status, 300);
    // A row without a status or a clock says nothing that can be placed among the others.
    if (!description || !text(row.date_time, 40)) continue;
    const clock = clockOf(row.date_time);
    const place = text(row.location, 120);
    const location = place && !DRIVER.test(place) ? place : '';
    const key = JSON.stringify([clock, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const step = kurlyStepStage(description);
    const worded = step ? { stage: step, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    const event: CarrierEvent = { ...clock, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) };
    const driver = DRIVER_NAME.exec(place)?.[1];
    kept.push({ at: instantOf(event), index: kept.length, event, courier: driver ? { name: driver } : {}, remark: text(row.remark, 200) });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; the page lists the rows oldest first, so rows of one minute take the later one as newer.
  kept.sort((a, b) => b.at - a.at || b.index - a.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  // The page lights the rail's step for the waybill's level; without a level it names, the rows set the stage.
  const level = kurlyLevelStage(data.level);
  const lead = level ? undefined : leadingScan(events, STATUS_MAP);
  const stage = level ?? lead?.stage as Stage | undefined;
  const note = stage === 'delivered' ? kept.find(({ event }) => event.stage === 'delivered')?.remark : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: level ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...courierFields(kept.map(({ courier }) => courier)),
    ...(note ? { delivery_note: note } : {}),
    events,
  };
}
