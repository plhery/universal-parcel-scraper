import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Spaceship's sub-tags, which it gives every scan of whichever carrier moves the parcel. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(({ code, stage }) => [code, stage as Stage]));
const KEPT = 'The parcel keeps the stage it had.';
/** The sub-tags that move nothing. */
const GAPS: ReadonlyMap<string, string> = new Map([
  ['arrived_destination.customer_contacted', `The carrier contacted the recipient before the delivery. ${KEPT}`],
  ['arrived_destination.delivery_appointment_scheduled', `The carrier set a day for the delivery. ${KEPT}`],
  ['exception.tracking_number_changed', `The parcel got another number. ${KEPT}`],
  ['expired.no_recent_updates', `The carrier has shown nothing new for a month. ${KEPT}`],
  ['pending.pending_for_carrier', `The carrier has not scanned it yet. ${KEPT}`],
  ['pending.carrier_account_not_connected', `Spaceship cannot read the carrier. ${KEPT}`],
  ['pending.no_updates_yet', `The carrier has not scanned it yet. ${KEPT}`],
  ['pending.no_recent_updates', `The carrier has shown nothing new for a month. ${KEPT}`],
  ['pending.wrong_carrier', `Spaceship cannot read the carrier. ${KEPT}`],
  ['pending.unrecognized_carrier', `Spaceship cannot read the carrier. ${KEPT}`],
]);

/** The tags, the part of a sub-tag before its dot, for a sub-tag its documentation does not list. */
const TAGS: ReadonlyMap<string, Stage> = new Map([
  ['preparing', 'registered'],
  ['fulfilled', 'registered'],
  ['in_transit', 'in_transit'],
  ['attempt_failed', 'failed_attempt'],
  ['delivered', 'delivered'],
  ['exception', 'exception'],
]);

// The sub-tag of any movement it has no other one for. Spaceship files such a scan by its own reading of the
// carrier's words, so the words may still tell of a customs hold or a pickup point.
const LOOSE = 'in_transit.on_the_way';

/**
 * A scan's stage, by its sub-tag. The catch-all for movements, and a sub-tag the documentation does not list,
 * yield to wording the shared rules read as another stage. A delivery needs its own sub-tag: "delivered to the
 * airline" is a movement.
 */
export function spaceshipStage(code: string | null, wording: string): ClassifiedWording | null {
  if (code !== null && GAPS.has(code)) return null;
  const listed = code === null ? undefined : CODES.get(code);
  if (listed && code !== LOOSE) return { stage: listed, source: 'carrier_map' };
  const stage = listed ?? (code === null ? undefined : TAGS.get(code.split('.')[0]!));
  const worded = classifyWording(wording, 'pending');
  const said = worded.source === 'none' || (stage !== undefined && (worded.stage === stage || worded.stage === 'delivered')) ? null : worded;
  return said ?? (stage ? { stage, source: 'carrier_map' } : null);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const staged = spaceshipStage(code, normalizeStatusWording(wording));
    return staged?.source === 'carrier_map' ? staged.stage : undefined;
  },
  gaps: [...GAPS].map(([code, note]) => ({ code, note })),
};
