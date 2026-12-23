/**
 * A registration a carrier writes after the parcel has moved, read as no step back.
 * Every adapter's and provider's result goes through it before it leaves the package.
 */
import { STAGES, type Stage } from '#catalog';
import { classifyWording, languageStageStatus } from '../status/index.js';
import { explicitOffsetTime } from '../time/index.js';
import { isRecord } from '../types.js';
import { isFinalStage } from './final.js';
import type { CarrierEvent, CarrierResult } from './index.js';

const stages = new Set<string>(STAGES);
/** Stages that show the parcel has moved. A customs filing or a problem can come before it has. */
const MOVED = new Set<Stage>(['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered', 'returned']);
/** How long after the first movement a registration is still that moment's record. */
const SAME_MOMENT_MS = 60_000;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/** The stage a scan is read in, as the consumer reads it: declared, else by its wording. Null when no map or rule read it. */
export function reading(event: unknown): Stage | null {
  if (!isRecord(event)) return null;
  const declared = typeof event.stage === 'string' && stages.has(event.stage) ? event.stage as Stage : undefined;
  if (declared) return event.stage_source === 'none' ? null : declared;
  const wording = classifyWording(typeof event.description === 'string' ? event.description : '', 'in_transit');
  return wording.source === 'none' ? null : wording.stage;
}

/**
 * Each scan's instant, or, in a history with none, its wall clock. A scan with neither,
 * or with a wall clock among instants, is not ordered.
 */
export function clocks(events: readonly unknown[]): (number | null)[] {
  const field = (event: unknown, key: 'time' | 'local_time') => isRecord(event) && typeof event[key] === 'string' ? event[key] : '';
  const instants = events.map(event => explicitOffsetTime(field(event, 'time'))?.timestamp ?? null);
  if (instants.some(at => at !== null)) return instants;
  return events.map(event => {
    const wall = [field(event, 'local_time'), field(event, 'time')].find(value => WALL_CLOCK.test(value));
    const at = wall ? Date.parse(`${wall}Z`) : Number.NaN;
    return Number.isFinite(at) ? at : null;
  });
}

/** A notice without a stage of its own that shows `registered`, the stage of the scan before it in the carrier's list. */
const keptRegistered = (event: unknown): boolean => isRecord(event) && event.stage === 'registered' && event.stage_source === 'none';

/**
 * A registration (a label created, data received, a pre-advice) dated after a scan that moved
 * the parcel, such as a partner's label or a line's order row written once the parcel is on its
 * way, is no step back: it is in transit, even after an acceptance, since a label is not one.
 * One dated first, or within a minute after the first movement, stays registered: a copy a
 * provider dates seconds after the scan it came with is that scan's record. Its stage then
 * comes from this reading of the carrier's sequence, so its source is `carrier_map`. A result
 * whose current stage is registered for its newest scan, a registration after a movement, is
 * at the newest stage before it: the latest physical stage, or a customs step or a problem after
 * it, such as a delivery the carrier withdrew. An acceptance advances to transit for a later
 * partner registration once the first movement's minute has passed. A late registration that repeats one from
 * before the movement word for word, under the same code, is that registration told again: a notice on the stage
 * the parcel had, with no source of its own. So is a notice a carrier's map leaves without a stage of its own
 * (`stage_source` none) that kept `registered` from such a late registration before it. One dated after the
 * delivery, or after the return to the sender, moves nothing any more: it stays registered, and the result keeps
 * that last step.
 */
export function readLateRegistrations(result: CarrierResult): CarrierResult {
  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  if (events.length < 2) return result;
  const read = events.map(reading);
  const at = clocks(events);
  const order = events.flatMap((_, index) => at[index] === null ? [] : [index]).sort((left, right) => at[left]! - at[right]!);
  const late = new Set<number>();
  const settled = new Set<number>();
  // The registrations before the movement, by code and wording, and the late ones that repeat them with the stage then.
  const key = (event: unknown) => isRecord(event) ? JSON.stringify([event.provider_code ?? null, typeof event.description === 'string'
    ? event.description.replace(/\s+/g, ' ').trim().toLowerCase() : '']) : '';
  const registered = new Set<string>();
  const echoes = new Map<number, Stage>();
  let movedAt: number | null = null;
  // The newest state once the parcel moved: a movement's, or a customs step's or a problem's after it.
  let state: Stage = 'accepted';
  for (let start = 0; start < order.length;) {
    let end = start;
    while (end < order.length && at[order[end]!] === at[order[start]!]) end++;
    const together = order.slice(start, end);
    for (const index of together) {
      if (late.size && at[index]! - movedAt! > SAME_MOMENT_MS && keptRegistered(events[index])) {
        echoes.set(index, state === 'accepted' && settled.size ? 'in_transit' : state);
      }
      if (read[index] !== 'registered') continue;
      if (movedAt === null) {
        registered.add(key(events[index]));
        continue;
      }
      late.add(index);
      if (at[index]! - movedAt <= SAME_MOMENT_MS) continue;
      if (registered.has(key(events[index]))) echoes.set(index, state);
      else if (!isFinalStage(state)) settled.add(index);
    }
    const movement = together.find(index => MOVED.has(read[index] as Stage));
    if (movement !== undefined) movedAt ??= at[movement]!;
    const current = movement ?? together.find(index => read[index] !== null && read[index] !== 'registered' && read[index] !== 'pending');
    if (current !== undefined && movedAt !== null) state = read[current]!;
    start = end;
  }
  if (!late.size) return result;
  const newest = order.filter(index => at[index] === at[order.at(-1)!]);
  const headline = result.current_stage === 'registered' && newest.some(index => late.has(index) || echoes.has(index))
    && newest.every(index => read[index] !== 'registered' || late.has(index));
  const stage = state === 'accepted' && newest.some(index => settled.has(index)) ? 'in_transit' : state;
  const echo = (index: number) => echoes.has(index) ? { stage: echoes.get(index)!, stage_source: 'none' } : undefined;
  return {
    ...result,
    ...(headline ? { current_stage: stage, current_stage_source: 'carrier_map', status: languageStageStatus(stage) } : {}),
    events: events.map((event, index) => settled.has(index)
      ? { ...event as CarrierEvent, stage: 'in_transit', stage_source: 'carrier_map' }
      : echoes.has(index) ? { ...event as CarrierEvent, ...echo(index) } : event) as CarrierEvent[],
  };
}
