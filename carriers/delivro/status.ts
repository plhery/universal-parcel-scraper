import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The checkpoints of a Dispatch Science tracker, shared by every courier on the platform: the
 * platform words them, in English when asked in English and in French otherwise. A checkpoint's
 * own status code is the order's status when it was written, not what the checkpoint says: a hold
 * keeps "picked up", so the wording alone stages it.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['order information received', 'registered'],
  ['informations de la commande reçues', 'registered'],
  ['order picked up', 'accepted'],
  ['commande récupérée', 'accepted'],
  ['order put on hold', 'exception'],
  ['commande mise en attente', 'exception'],
  ['order released', 'in_transit'],
  ['commande débloquée', 'in_transit'],
  ['order delivered', 'delivered'],
  ['commande livrée', 'delivered'],
]);

/**
 * The order's status, Dispatch Science's order status enum as the tracking page's script names it,
 * with the label of the page's progress rail where it has one. The rail counts "en route" as past
 * the pickup without naming it, and says nothing of a delivery round, so it is in transit.
 */
const ORDER: ReadonlyMap<string, { stage: Stage; label: string }> = new Map([
  ['0', { stage: 'registered', label: 'Received' }],
  ['1', { stage: 'registered', label: 'Assigned' }],
  ['2', { stage: 'accepted', label: 'Picked Up' }],
  ['3', { stage: 'in_transit', label: 'En Route' }],
  ['4', { stage: 'delivered', label: 'Delivered' }],
  ['91', { stage: 'exception', label: 'Cancelled' }],
]);

/** Wordings one courier's tracker shows beyond the platform's, keyed in `normalizeStatusWording` form. */
export type DispatchScienceWordings = ReadonlyMap<string, Stage>;

// The dispatcher's notes, which follow a checkpoint's wording in brackets.
const NOTES = / \(.*\)$/u;

/** The stage the platform's map, then the courier's own wordings, give a checkpoint's wording, whatever notes follow it. */
export function dispatchScienceMappedStage(wording: string, own?: DispatchScienceWordings): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  const mapped = (words: string) => WORDINGS.get(words) ?? own?.get(words);
  return mapped(normalized) ?? mapped(normalized.replace(NOTES, ''));
}

/** The stage and the page's label for an order status code. */
export function dispatchScienceOrder(code: string): { stage: Stage; label: string } | undefined {
  return ORDER.get(code);
}

/**
 * A checkpoint's stage from the maps, else a hold the tracker flags as an interruption, else the
 * shared wording rules. Wording none of them knows stays without a stage, open for review.
 */
export function dispatchScienceStage(wording: string, interruption: boolean, own?: DispatchScienceWordings): ClassifiedWording | null {
  const mapped = dispatchScienceMappedStage(wording, own);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (interruption) return { stage: 'exception', source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/**
 * A courier's map: checkpoints carry wording only, and the order's status code stands for an order
 * without checkpoints.
 */
export function dispatchScienceStatusMap(own?: DispatchScienceWordings): CarrierStatusMap {
  return {
    stage: (code, wording) => (code ? dispatchScienceOrder(code)?.stage : dispatchScienceMappedStage(wording, own)),
    gaps: [],
    wholeWording: true,
  };
}

/** The platform's map, for Délivro and every courier on it without wordings of its own. */
export const statusMap: CarrierStatusMap = dispatchScienceStatusMap();

/** Délivro's names for the platform's readings. */
export const delivroOrder = dispatchScienceOrder;
export const delivroStage = (wording: string, interruption: boolean): ClassifiedWording | null => dispatchScienceStage(wording, interruption);
