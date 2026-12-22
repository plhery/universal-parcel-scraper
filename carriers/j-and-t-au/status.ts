import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { jAndTWording } from './wording.js';

/** A wording as the map keys it: normalized, without the people and phones it names, its closing courtesy or full stop. */
const key = (wording: string) => normalizeStatusWording(jAndTWording(wording)).replace(/[\s.。]+$/u, '');

/**
 * The tracker's scans carry no code, only a sentence. Those seen in replies are
 * mapped, in English and in the Chinese the tracker answers other languages
 * with; other wording falls to the shared rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  // J&T collected an imported parcel from the customs broker; the shared rules would read it as held by customs.
  ['The parcel has been picked up from customs clearance.', 'accepted'],
  ['包裹已从清关行取件。', 'accepted'],
  ['The parcel has been successfully picked up and is being prepared for transportation.', 'accepted'],
  ['快件已揽收成功，运输准备中。', 'accepted'],
  ['The parcel arrives at the distribution center and is prepared for transport to the next destination.', 'in_transit'],
  ['快件到达转运中心，做发往下一站的运输准备', 'in_transit'],
  ['The parcel is dispatched from the transit center to the next destination', 'in_transit'],
  ['快件从转运中心发往下一站', 'in_transit'],
  ['Your parcel is out for delivery.', 'out_for_delivery'],
  ['Your parcel has been delivered.', 'delivered'],
  // The delivery round's outcome when it fails: the shared rules would read a closed building as transit.
  ["The building was closed when we arrived. We'll try again.", 'failed_attempt'],
  ["We couldn't deliver - the address details appear to be incorrect. Please update your delivery address.", 'failed_attempt'],
  ["We couldn't access your delivery address. We'll try again.", 'failed_attempt'],
  ["We couldn't deliver safely at this address. We'll try again or contact you.", 'failed_attempt'],
  ['Your parcel has been returned.', 'returned'],
] as const).map(([wording, stage]) => [key(wording), stage]));

/** The stage the map gives a scan's wording. */
export function jAndTAuMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(key(wording));
}

/** A scan's stage: its wording in the map, else the shared wording rules, else nothing. */
export function jAndTAuStage(wording: string): ClassifiedWording | null {
  const mapped = jAndTAuMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** J&T Australia's customer service line, which a forwarder relaying its scans can close a sentence with. */
export const J_AND_T_AU_HOTLINE = /[\s.]*customer service\s*[:：]\s*\d[\d\s]*$/i;

/**
 * The stage the map gives one of J&T Australia's scans that a forwarder relays after handing the parcel
 * over at the destination, with or without the customer service line: its pickup there is that
 * handover, not the parcel's acceptance, and is in transit.
 */
export function jAndTAuRelayedStage(wording: string): Stage | undefined {
  const stage = jAndTAuMappedStage(wording.replace(J_AND_T_AU_HOTLINE, '.'));
  return stage === 'accepted' ? 'in_transit' : stage;
}

// The map's sentences other carriers write too: alone, they do not say J&T Australia has the parcel.
const SHARED_WORDINGS: ReadonlySet<string> = new Set(
  ['Your parcel is out for delivery.', 'Your parcel has been delivered.', 'Your parcel has been returned.'].map(key));

/**
 * Whether a forwarder's history relays J&T Australia's scans: one of them is in its own words,
 * not only in a sentence other carriers write too ("Your parcel has been delivered.").
 */
export function relaysJAndTAu(wordings: readonly string[]): boolean {
  return wordings.some((wording) => {
    const mapped = key(wording.replace(J_AND_T_AU_HOTLINE, '.'));
    return WORDINGS.has(mapped) && !SHARED_WORDINGS.has(mapped);
  });
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jAndTAuMappedStage(wording),
  gaps: [],
};
