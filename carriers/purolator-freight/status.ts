import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The wording of the history rows of Purolator Freight's XML trace. The rows carry no code. */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  // The shipper asked for a pickup; the freight is not collected yet.
  ['pickup request received', 'registered'],
  ['picked up', 'accepted'],
  ['in transit', 'in_transit'],
  ['loaded on trailer', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
]);

// "Trailer Departed For Saskatoon From": the wording names the next terminal and the remark the one left.
const DEPARTED = /^trailer departed for \S/;

/**
 * Rows that keep the stage of the row before them: they follow a trailer or the paperwork, and the
 * trace lists them after the freight left on its delivery run, and after its delivery.
 */
const GAPS = [
  { wording: 'manifested', note: 'A trailer manifest. Its terminal can be another than the one holding the freight, and it can follow "Out For Delivery".' },
  { wording: 'manifested for delivery', note: 'The delivery run\'s manifest, listed with "Out For Delivery" at the same clock.' },
  { wording: 'trailer arrived', note: 'A trailer\'s arrival, with "In Transit" as its remark. It can follow "Out For Delivery" and the delivery.' },
  { wording: 'appointment required for delivery', note: 'A notice that the consignee needs a delivery appointment, at the delivering terminal, listed before any movement.' },
  { wording: 'erp billed', note: 'The bill being issued, listed weeks after the delivery.' },
] as const;
const GAP_WORDINGS: ReadonlySet<string> = new Set(GAPS.map((gap) => gap.wording));

/** The stage the map gives a row's whole wording, if it knows it. */
export function purolatorFreightMappedStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return STAGES.get(normalized) ?? (DEPARTED.test(normalized) ? 'in_transit' : undefined);
}

/**
 * A row's stage from the map, else from the shared wording rules. A row the map leaves without a
 * stage on purpose keeps none, and wording neither knows stays without one for review.
 */
export function purolatorFreightStage(wording: string): ClassifiedWording | null {
  const mapped = purolatorFreightMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (GAP_WORDINGS.has(normalizeStatusWording(wording))) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => purolatorFreightMappedStage(wording),
  gaps: GAPS,
  wholeWording: true,
};
