import { NoHistoryError } from '../errors/index.js';
import type { CarrierEvent } from './index.js';
import { plannedEvent, plannedEvents, type PlannedEvent } from './planned.js';

/**
 * For a tracker that writes the delivery round and the delivery from the route's plan, each at its planned time, not
 * from a scan: whether a row is one of those last steps.
 */
export const plannedDelivery = (event: Pick<CarrierEvent, 'stage'>): boolean =>
  event.stage === 'out_for_delivery' || event.stage === 'delivered';

/** The rows of an answer that are scans, and the plan's steps held back from them as written ahead. */
export interface WrittenDelivery<T extends CarrierEvent> {
  readonly scans: T[];
  /** The held steps' clocks, as a result's `written_ahead`, and the steps themselves, as its `planned_events`. */
  readonly ahead: { readonly written_ahead: string[]; readonly planned_events: PlannedEvent[] } | null;
}

/**
 * `events` without the rows that `planned` names, which stay as steps written ahead of their clocks however long ago
 * those passed: the parcel keeps the stage of its last scan.
 */
export function withoutPlanned<T extends CarrierEvent>(events: readonly T[], planned: (event: T) => boolean): WrittenDelivery<T> {
  const held = events.filter(planned);
  const scans = events.filter((event) => !held.includes(event));
  const clocks = [...new Set(held.map((event) => event.time ?? event.local_time).filter((clock): clock is string => !!clock))];
  return { scans, ahead: held.length ? { written_ahead: clocks, planned_events: plannedEvents(held.map(plannedEvent)) } : null };
}

/** `events` without the plan's delivery round and delivery. */
export const withoutPlannedDelivery = <T extends CarrierEvent>(events: readonly T[]): WrittenDelivery<T> =>
  withoutPlanned(events, plannedDelivery);

/** The answer of a tracker that lists only steps of its plan: no history, with the steps it wrote ahead. */
export function onlyPlanned(provider: string, message: string, ahead: NonNullable<WrittenDelivery<CarrierEvent>['ahead']>): NoHistoryError {
  return new NoHistoryError(provider, message, {
    reason: 'written_ahead', writtenAhead: ahead.written_ahead, plannedEvents: ahead.planned_events,
  });
}

/** The answer of a tracker that lists only its plan's last steps. */
export const onlyPlannedDelivery = (provider: string, name: string, ahead: NonNullable<WrittenDelivery<CarrierEvent>['ahead']>): NoHistoryError =>
  onlyPlanned(provider, `${name} lists only a delivery written from its plan`, ahead);
