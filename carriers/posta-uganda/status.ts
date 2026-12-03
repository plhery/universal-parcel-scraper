import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The mail statuses of Posta Uganda's e-Posta system, as its public Mail Tracking page reads them:
 * INTIMATED, the addressee told to collect, is the page's "Ready For Pick Up", and the page shows
 * any other status's words in lower case.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['NEW_MAIL', 'accepted'],
  ['IN_BAG', 'in_transit'],
  ['ADDED_TO_BAG', 'in_transit'],
  ['TRANSFERRED', 'in_transit'],
  ['IN_TRANSIT', 'in_transit'],
  ['RECEIVED', 'in_transit'],
  ['INTIMATED', 'ready_for_pickup'],
  ['DELIVERED', 'delivered'],
]);

// Statuses e-Posta's office screens give mail waiting on a counter's action, which say nothing of
// where the item is.
const WAITING = ['PENDING', 'READY'];

/** The page's words for a status. */
export function postaUgandaLabel(code: string): string {
  if (code === 'INTIMATED') return 'Ready For Pick Up';
  const words = code.split('_').join(' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The stage the map gives a status. */
export function postaUgandaMappedStage(code: string | null | undefined): Stage | undefined {
  return code ? CODES.get(code.trim().toUpperCase()) : undefined;
}

/** A scan's stage: its status, else the shared wording rules on its description, else nothing, which keeps it visible for review. */
export function postaUgandaStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = postaUgandaMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (WAITING.includes(code)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => postaUgandaMappedStage(code),
  gaps: WAITING.map((code) => ({ code, note: 'Mail waiting on an office’s action; it keeps the stage of the scan before it.' })),
};
