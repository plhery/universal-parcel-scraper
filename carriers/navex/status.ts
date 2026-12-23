import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Navex's event wording, in `normalizeStatusWording` form, as its tracker
 * shows it. The tracker shows no codes. Other wording falls to the shared
 * rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  // The merchant created the order, which then waits for a Navex driver to collect it.
  ['commande créée', 'registered'],
  ["en attente d'enlèvement", 'registered'],
  // Received at a Navex depot, the first one or the next one on the way, and sent between depots.
  ['réceptionné au magasin', 'in_transit'],
  ['transfert inter-dépôts', 'in_transit'],
  ['en cours de livraison', 'out_for_delivery'],
  // Delivery stopped until the merchant clears up a problem with the order.
  ["à vérifier avec l'expéditeur", 'exception'],
  // Delivery given up, then the parcel prepared, sent and handed back to the merchant.
  ['retour définitif', 'exception'],
  ['en préparation pour retour', 'exception'],
  ['retour expéditeur', 'exception'],
  ['retour traité', 'returned'],
]);

/** The wordings of the way back that do not name the sender. */
const WAY_BACK: ReadonlySet<string> = new Set(['retour définitif', 'en préparation pour retour']);

/** Whether an event is one of those. */
export const navexGoesBack = (wording: string): boolean => WAY_BACK.has(normalizeStatusWording(wording));

/** The stage Navex's own wording gives an event. */
export function navexMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

/** An event's stage: Navex's wording, else the shared rules, else nothing. */
export function navexStage(wording: string): ClassifiedWording | null {
  const mapped = navexMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  // The tracker gives no codes.
  stage: (code, wording) => (code ? undefined : navexMappedStage(wording)),
  gaps: [],
};
