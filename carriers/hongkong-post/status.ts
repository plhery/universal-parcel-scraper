import type { CarrierStatus } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// Hongkong Post's English event wordings, seen in its own tracking history.
// The chatbot repeats the latest one with a full stop. "Held by customs" is
// routine clearance that release and delivery follow. The customs information
// submitted after "Posted" is the declaration sent ahead of the parcel, before
// its electronic clearance and departure: not the parcel at customs. So are the
// electronic clearance and the processing for departure that names it, at the
// processing centre before the hand-over to the carrier.
const WORDINGS = new Map<string, ClassifiedStatus>([
  ['sender is preparing item for posting', { status: 'pending', stage: 'registered' }],
  // "入庫收寄": the sender's warehouse taking the item in. Hongkong Post still gives the item no posting date and says
  // that its sender is preparing it.
  ['warehouse collection and delivery', { status: 'pending', stage: 'registered' }],
  ['posted', { status: 'in_transit', stage: 'accepted' }],
  ['posted (electronic customs information submitted)', { status: 'in_transit', stage: 'accepted' }],
  ['customs clearance information submitted to the destination customs', { status: 'in_transit', stage: 'in_transit' }],
  ['electronic customs cleared', { status: 'in_transit', stage: 'in_transit' }],
  ['arrived at processing centre', { status: 'in_transit', stage: 'in_transit' }],
  ['process completed for departure (electronic customs information submitted)', { status: 'in_transit', stage: 'in_transit' }],
  ['handed over to carrier / left for destination', { status: 'in_transit', stage: 'in_transit' }],
  ['arrived at processing centre (inward office of exchange)', { status: 'in_transit', stage: 'in_transit' }],
  ['held by customs', { status: 'in_transit', stage: 'customs' }],
  ['presented to customs', { status: 'in_transit', stage: 'customs' }],
  ['released from customs', { status: 'in_transit', stage: 'in_transit' }],
  ['released from customs / despatched from processing centre (inward office of exchange)', { status: 'in_transit', stage: 'in_transit' }],
  // The destination's delivering office taking the item in, before its round.
  ['arrived at delivery office', { status: 'in_transit', stage: 'in_transit' }],
  // The destination's office of exchange and its customs, which hold the item for a while on its way in.
  ['held at destination import office', { status: 'in_transit', stage: 'in_transit' }],
  ['departed from destination import office', { status: 'in_transit', stage: 'in_transit' }],
  ['presented to import customs', { status: 'in_transit', stage: 'customs' }],
  ['held for customs inspection', { status: 'in_transit', stage: 'customs' }],
  ['delivery incomplete', { status: 'exception', stage: 'failed_attempt' }],
  ['delivered', { status: 'delivered', stage: 'delivered' }],
]);

export function hongkongPostStatus(wording: string): ClassifiedStatus | undefined {
  return WORDINGS.get(wording.replace(/\s+/g, ' ').trim().replace(/\.$/, '').toLowerCase());
}

/**
 * The carrier's own map first, then the shared wording rules. A wording
 * neither knows keeps no stage, and its status stays unknown.
 */
export function classifyHongkongPostStatus(wording: string): { status: CarrierStatus; stage?: Stage; source?: string } {
  const mapped = hongkongPostStatus(wording);
  if (mapped) return { ...mapped, source: 'carrier_map' };
  const classified = classifyWording(wording);
  return classified.source === 'none' ? { status: 'unknown' }
    : { status: languageStageStatus(classified.stage), stage: classified.stage, source: classified.source };
}

/** What the map says about one scan: its wording, when the carrier's own map knows it. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => hongkongPostStatus(wording)?.stage, gaps: [] };
