/**
 * Pos Malaysia status vocabulary.
 *
 * Each tracking row has a summary (`process_summary`) and a label (`process`).
 * The summary says more and is read first, without the office a domestic one
 * ends with; the label stages a row whose summary the map does not know. Only
 * the parcel-level `process_status` value "DELIVERED" is a closed overall
 * state; everything else is derived from the latest event.
 *
 * Unknown summaries remain visible without inventing a movement or terminal
 * stage. The fixed labels come from the official tracking SPA's sample data
 * and identity-bound tracking responses.
 */
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const SUMMARY_STATUS: Record<string, ClassifiedStatus> = {
  'Delivery completed': { status: 'delivered', stage: 'delivered' },
  'Out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'Preparing for delivery': { status: 'in_transit', stage: 'in_transit' },
  'Sorting completed': { status: 'in_transit', stage: 'in_transit' },
  'On the way': { status: 'in_transit', stage: 'in_transit' },
  'Collected': { status: 'in_transit', stage: 'accepted' },
  'Item arrived at delivery office': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel is being transported to the next facility': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel has arrived at destination facility for Processing': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel is being transported to destination country': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel has arrived at our facility for sorting': { status: 'in_transit', stage: 'in_transit' },
  // Live summaries of international items; a cleared item resumes transit.
  'Arrived at International Hub': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel has been presented to the Customs Authority for inspection': { status: 'in_transit', stage: 'customs' },
  'Your parcel has been cleared by the Customs Authority': { status: 'in_transit', stage: 'in_transit' },
  'Your item is being sorted in destination facility': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel is out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'Destination station has delivered your parcel. Thank you!': { status: 'delivered', stage: 'delivered' },
  // The return scan of an item sent back, under the process "Return completed".
  'We have returned the parcel to the sender Thank you!': { status: 'exception', stage: 'returned' },
  'Sorting in progress': { status: 'in_transit', stage: 'in_transit' },
  // A domestic consignment's live summaries, and the short labels beside them.
  'Your order has been created and is ready to be shipped': { status: 'pending', stage: 'registered' },
  'Ready to ship': { status: 'pending', stage: 'registered' },
  'Your parcel arrived at our hub for sorting': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel has arrived at our facility for processing': { status: 'in_transit', stage: 'in_transit' },
  'Processing': { status: 'in_transit', stage: 'in_transit' },
  'Transfer in progress': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel is being prepared for delivery': { status: 'in_transit', stage: 'in_transit' },
  'Preparing to deliver': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel is with our courier and is out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'We have delivered your parcel. Thank you!': { status: 'delivered', stage: 'delivered' },
};

// Labels that do not name the step: "Transfer in progress" is a parcel on its way to the destination country and one that arrived there.
const SHARED_LABELS: ReadonlySet<string> = new Set(['Transfer in progress', 'Sorting in progress', 'Processing']);

/** A domestic summary ends with the scan's office. */
function withoutOffice(summary: string, office: string): string {
  return office && summary.endsWith(` ${office}`) ? summary.slice(0, -office.length - 1).trimEnd() : summary;
}

/** A scan's words: its label, which heads it on the page, or the known summary shown below a label that does not name the step. */
export function posMalaysiaWording(summary: string, label: string, office: string): string {
  const plain = withoutOffice(summary, office);
  return SHARED_LABELS.has(label) && Object.hasOwn(SUMMARY_STATUS, plain) ? plain : label || summary;
}

/** Only an explicit summary, with or without the scan's office after it, or a known label establishes a stage. */
export function classifyPosMalaysiaStatus(summary: string, label = '', office = ''): ClassifiedStatus | null {
  const known = [withoutOffice(summary, office), label].find((text) => Object.hasOwn(SUMMARY_STATUS, text));
  return known === undefined ? null : SUMMARY_STATUS[known]!;
}

/** Whether the map knows this summary, for tests and documentation. */
export function isMappedPosMalaysiaSummary(summary: string): boolean {
  return Object.hasOwn(SUMMARY_STATUS, summary);
}

const SUMMARY_STAGE = new Map<string, Stage>(Object.entries(SUMMARY_STATUS).map(([summary, { stage }]) => [normalizeStatusWording(summary), stage]));

/**
 * What the map says about one scan. The stored scan keeps the row's label or its summary (`posMalaysiaWording`);
 * the delivery the parcel's status adds reads "Delivered". The adapter appends a scan's reason in brackets.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === 'DELIVERED' && wording === 'delivered' ? 'delivered' : SUMMARY_STAGE.get(wording.replace(/\s*\([^()]*\)$/, ''))),
  gaps: [],
  wholeWording: true,
};
