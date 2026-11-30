import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The shipping history's milestones the adapter keeps, in the words it keeps of them: the
 * terminal system's notes up to the route, driver, manifest and status-change fields that follow.
 */
const MILESTONES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['pickup assigned', 'registered'],
  ['pickup completed', 'accepted'],
  ['pro closed for local delivery', 'in_transit'],
  ['pro dispatched for local delivery', 'out_for_delivery'],
  ['pro delivered', 'delivered'],
]);
// "Pro loaded on Trailer DA to HS" and "Manifest status changed to Arrive, destination HS", by terminal.
const LINEHAUL = /^(?:pro loaded on trailer [a-z]{2,3} to [a-z]{2,3}|manifest status changed to arrive, destination [a-z]{2,3})$/;
// A delivery appointment and the hold that waits for it.
const APPOINTMENT = /^(?:appt scheduled for\b|pro on hold$)/;

/** The steps of the page's progress strip, the newest done one being where the freight is. */
const STEPS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['picked up', 'accepted'],
  ['in transit', 'in_transit'],
  ['arrival at destination terminal', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
]);

// The status between terminals: "Dispatched from Chicago for Seattle".
const DISPATCHED = /^dispatched from \S.* for \S.*$/;

const stepStage = (wording: string): Stage | undefined => {
  const key = normalizeStatusWording(wording);
  return STEPS.get(key) ?? (DISPATCHED.test(key) ? 'in_transit' : undefined);
};

function milestoneStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  return MILESTONES.get(key) ?? (LINEHAUL.test(key) ? 'in_transit' : undefined);
}

/** The stage of a kept milestone. */
export function herculesStage(wording: string): ClassifiedWording | null {
  const stage = milestoneStage(wording);
  return stage ? { stage, source: 'carrier_map' } : null;
}

/** The stage of a progress-strip step or of the status, which shares the strip's words. */
export function herculesStepStage(step: string): ClassifiedWording | null {
  const stage = stepStage(step);
  return stage ? { stage, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => milestoneStage(wording) ?? stepStage(wording),
  wholeWording: true,
  gaps: [],
  gapNote: (_code, wording) => (APPOINTMENT.test(normalizeStatusWording(wording))
    ? 'A delivery appointment, and the hold that waits for it, say nothing of where the freight is and keep the stage before them.'
    : undefined),
};
