import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// One vocabulary serves direct tracking and scans a provider files under
// Emile's name. Neutral fees and notices keep a parcel's preceding milestone.
const STAGES = new Map<string, Stage>(statuses.entries.map(entry =>
  [normalizeStatusWording(entry.wording), (entry.stage ?? 'pending') as Stage]));

// The round's courier was not let into the building, or found it or the business closed ("Meuble fermé", as Emile writes
// it in Montreal): a visit missed, which Emile follows with another task or a RE-DELIVERY ATTEMPT.
// Under other remarks, or none, the same milestone is a parcel held for information.
const VISIT_MISSED = /^delivery exception \((?:[^()]*; )?(?:apartment entry failed|business closed|meuble fermé)\)$/;

export function emileStage(label: string): Stage | undefined {
  const whole = normalizeStatusWording(label);
  if (VISIT_MISSED.test(whole)) return 'failed_attempt';
  // A scan is shown with its remark in brackets after the milestone.
  const wording = STAGES.has(whole) ? whole : whole.replace(/ \(.*\)$/, '');
  if (/^waybill generated for (?:…|[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(wording)) return 'registered';
  return STAGES.get(wording);
}

// track_point_code identifies an operation; status_number is only its position
// in this shipment's history. Wording distinguishes delivery from a return.
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => emileStage(wording),
  gaps: [],
};
