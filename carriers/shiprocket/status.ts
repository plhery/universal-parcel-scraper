import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The rows seen, by their `normalizeStatusWording` wording.
const ROWS = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The rows of a courier that names its people and hubs in them: "OFD with DE" and the delivery executive, the executive
// given the parcel, its arrival at a hub (RCH_RDC), and the round put off to the next day.
const PATTERNS: readonly (readonly [RegExp, Stage])[] = [
  [/^ofd with de\b/, 'out_for_delivery'],
  [/^assigned to de\b/, 'in_transit'],
  [/^rch_rdc(?:_[a-z]+)? by user\b/, 'in_transit'],
  [/^rescheduled for tomorrow due to\b/, 'failed_attempt'],
];

/** RTO, return to origin: the parcel on its way back to the merchant. */
const RTO = /^rto\b|\bfor rto$|\border rto\b/;
/** Amazon's courier gives the delivery up: from there the parcel goes back to the merchant, without a row that says RTO. */
const GIVEN_UP = 'undeliverable';
/** The merchant has it back: "MU - ORDER RTO DELIVERED MIS". */
const RTO_DELIVERED = /\brto\b.*\bdelivered\b/;

/** Whether a row says the parcel goes back to the merchant, so that the rows after it are the return's. */
export function shiprocketReturning(wording: string): boolean {
  const normalized = normalizeStatusWording(wording);
  return normalized === GIVEN_UP || RTO.test(normalized);
}

/** The stage the map gives a row's wording, if it knows it. A return under way is an exception, a completed one is returned. */
export function shiprocketScanStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return ROWS.get(normalized) ?? (RTO_DELIVERED.test(normalized) ? 'returned' : RTO.test(normalized) ? 'exception' : PATTERNS.find(([pattern]) => pattern.test(normalized))?.[1]);
}

/**
 * A row's stage from the map, else from the shared wording rules. Wording
 * neither knows stays without a stage, so it remains visible for review.
 */
export function shiprocketStage(description: string): ClassifiedWording | null {
  const mapped = shiprocketScanStage(description);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'pending');
  return worded.source === 'none' ? null : worded;
}

/** The rows carry wording only. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : shiprocketScanStage(wording)),
  gaps: [{ wording: normalizeStatusWording('ReturnInitiated'), note: 'Amazon makes a return label, before a delivery or after it: no movement.' }],
};
