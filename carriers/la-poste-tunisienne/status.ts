import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// The tracker words the postal union's events in French: (Otb) marks the
// leg out of the posting country, (Inb) the leg into the destination and the
// domestic delivery. A customs office's inspection is "Colis visité".
const STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['recevoir les envois du client (otb)', 'accepted'],
  ["reception de l'envoi au guichet", 'accepted'],
  ['envoyer vers le prochain point de traitement (otb)', 'in_transit'],
  ['envoyer vers le prochain point de traitement (inb)', 'in_transit'],
  ['reception des envois au centre de traitement (otb et national)', 'in_transit'],
  ["reception de l'envoi au centre de traitement", 'in_transit'],
  ['inserer envoi dans le sac (otb)', 'in_transit'],
  ['recevoir les envois aux bureaux echanges (otb)', 'in_transit'],
  ['expedié envoie vers sa destination', 'in_transit'],
  ['send item abroad (edi-received)', 'in_transit'],
  ['recevoir envoi au bureau echange (inb)', 'in_transit'],
  ['recevoir envoi au bureau de livraison (inb)', 'in_transit'],
  ['remettre envoi a la douane (inb)', 'customs'],
  ['envoyer les colis aux centres douaniers', 'customs'],
  ['colis visité', 'customs'],
  ['envoi livré', 'delivered'],
]);

/** A scan's stage: the tracker's own wording first, then the shared French wording rules. */
export function laPosteTunisienneStage(wording: string): ClassifiedWording | null {
  const stage = STAGES.get(normalizeStatusWording(wording));
  if (stage) return { stage, source: 'carrier_map' };
  const staged = classifyWording(wording, 'in_transit');
  return staged.source === 'none' ? null : staged;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : STAGES.get(normalizeStatusWording(wording))),
  gaps: [],
};
