import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import { chronopostFrench, chronopostLabels } from './language.js';

type ChronopostStage = ClassifiedWording['stage'];

const RETURN_CODE = 'R';
const RETURN_LABEL = 'Colis en retour expéditeur';

/** Each code with the wordings observed under it. Partner events can reuse codes, so both must agree. */
const OBSERVED: ReadonlyArray<readonly [code: string, label: string, stage: ChronopostStage]> = [
  ['DC', "Colis en cours de préparation chez l'expéditeur", 'registered'],
  // Written with the label, before the parcel is handed over: it is one of several in a shipment.
  ['EA', "Colis faisant partie d'une expédition groupée", 'registered'],
  ['DB', "Colis déposé par l'expéditeur", 'accepted'],
  // The post office counter that takes in a parcel the sender drops there, seconds before the drop itself (DB).
  ['DY', 'Colis enregistré par le bureau de poste', 'accepted'],
  // The sender's drop-off at a Chronopost counter, before the departure agency's sort.
  ['DV', 'Colis déposé en point de vente Chronopost', 'accepted'],
  // The courier takes over a parcel dropped at a pickup point, right after the point hands it over.
  ['PC', 'Colis pris en charge par le transporteur', 'accepted'],
  // The same take-over under another code, at the second of La Poste's PC1 for that parcel.
  ['PE', 'Colis pris en charge par le transporteur', 'accepted'],
  // The first depot's sort, under either code, as it takes the parcel over.
  ['SC', "Tri effectué dans l'agence de départ", 'in_transit'],
  ['EC', "Tri effectué dans l'agence de départ", 'in_transit'],
  // An export parcel's first depot, its transit and its customs release on the way abroad.
  ['EE', "Colis en cours de traitement dans l'agence export", 'in_transit'],
  ['TS', 'Colis en transit', 'in_transit'],
  ['ST', 'Colis dédouané', 'in_transit'],
  // The same release under another code, a minute after the hub's transit scan, before ST repeats it.
  ['E', 'Colis dédouané', 'in_transit'],
  ['TS', "Colis en cours d'acheminement", 'in_transit'],
  ['O', "Colis en cours d'acheminement", 'in_transit'],
  ['TP', "Colis en cours d'acheminement", 'in_transit'],
  // The same, under SV, once a customs hold for missing documents was lifted.
  ['SV', "Colis en cours d'acheminement", 'in_transit'],
  ['T', "Entrée dans l'agence", 'in_transit'],
  // The pickup point hands the courier the parcel the sender dropped there; the courier's take-over follows.
  ['TT', 'Colis remis par le relais Pickup au chauffeur', 'accepted'],
  ['EI', 'Colis entré dans le pays de destination', 'in_transit'],
  ['SJ', "Problème douanier résolu, colis en cours d'acheminement", 'in_transit'],
  // The delivery depot's sort, ahead of its round.
  ['SD', "Tri effectué dans l'agence de distribution", 'in_transit'],
  ['ED', "Tri effectué dans l'agence de distribution", 'in_transit'],
  ['A2', "Colis retardé à l'agence de distribution", 'in_transit'],
  // A delay on the way, like the delivery depot's: the parcel moves on by itself.
  ['CR', "Colis retardé durant l'acheminement", 'in_transit'],
  ['AT', "Colis retardé durant l'acheminement", 'in_transit'],
  ['A1', "Colis retardé durant l'acheminement", 'in_transit'],
  // A depot repacked the parcel, a minute after its sort, and sent it on.
  ['RO', "Colis reconditionné pendant l'acheminement", 'in_transit'],
  ['IS', 'Livraison prévue lundi prochain', 'in_transit'],
  // The depot holds the parcel a day without trying to deliver it: a missort, an address being
  // checked, or a recipient closed that day. Delivery resumes on its own.
  ['SD', 'Livraison reportée de 24h', 'in_transit'],
  ['IA', 'Livraison reportée de 24h', 'in_transit'],
  // A delivery partner's postponement, which Chronopost relays without a reason or an attempt.
  // Nothing is asked of the recipient, so it is a delay as well.
  ['N', 'Livraison reportée', 'in_transit'],
  // The same postponement at the recipient's request, before any round: the parcel waits for the day the recipient
  // chose, with no attempt.
  ['N', 'Livraison reportée à la demande du destinataire', 'in_transit'],
  // The partner's missed round under the same code, with or without its reason, and the reason
  // restated once the recipient's instruction asks for another address: one attempt, before the
  // postponement that follows it.
  ['N', 'Colis non livré', 'failed_attempt'],
  ['N', 'Colis non livré : client absent', 'failed_attempt'],
  ['N', "Colis non livré : changement d'adresse nécessaire", 'failed_attempt'],
  ['N', 'Colis non livré : entreprise fermée', 'failed_attempt'],
  ['N', 'Colis non livré : destinataire en congés', 'failed_attempt'],
  ['N', 'Colis non livré : adresse inconnue ou incorrecte (Contact expéditeur ou destinataire en cours)', 'failed_attempt'],
  // The recipient refused the parcel at the pickup point: the return to the sender (R) follows.
  ['N', 'Colis refusé par le destinataire en point de retrait', 'exception'],
  // The round, the courier on the way to a pickup point and its arrival there. They come
  // within two minutes of the delivering partner's own scans, and La Poste's feed stages the
  // same scans alike as MD1, ET1 and AG1. After the round, the drop-off keeps its stage (see
  // the parser).
  ['TA', 'Colis en cours de livraison', 'out_for_delivery'],
  ['TA', 'Colis en cours de livraison par le livreur', 'out_for_delivery'],
  ['RB', 'Colis en cours de livraison au point de retrait', 'in_transit'],
  // After a missed delivery, the depot sends the parcel to a pickup point to wait there, written
  // with the round that carries it: the same drop-off as RB.
  ['IP', 'Colis en instance au point de retrait', 'in_transit'],
  ['AB', 'Colis mis à disposition au point de retrait', 'ready_for_pickup'],
  // The pickup point's receipt of the parcel, written with its arrival scan under MD.
  ['AB', 'Colis réceptionné par le point de retrait.', 'ready_for_pickup'],
  // The courier left the parcel at another pickup point than the one planned, where it waits.
  // Before the parcel has moved, it is the sender's drop-off at another point (see the parser).
  ['AB', 'Colis mis à disposition dans un point de retrait différent de celui prévu', 'ready_for_pickup'],
  // The same arrival at the pickup point, also written under SD and under MD.
  ['SD', 'Colis mis à disposition au point de retrait', 'ready_for_pickup'],
  ['MD', 'Colis mis à disposition au point de retrait', 'ready_for_pickup'],
  ['D', 'Livraison effectuée', 'delivered'],
  // The same delivery under another code.
  ['D1', 'Livraison effectuée', 'delivered'],
  // The recipient collects the parcel at the pickup point it waited at.
  ['RI', 'Colis remis au destinataire au point de retrait', 'delivered'],
  ['P', "Echec de livraison suite à l'absence du destinataire.", 'failed_attempt'],
  // A failed delivery whose next attempt waits for the recipient's instructions.
  ['RC', "Echec de livraison, en attente d'instructions pour nouvelle livraison", 'failed_attempt'],
  // The same failed delivery, filed under PA or NA.
  ['PA', "Echec de livraison, en attente d'instructions pour nouvelle livraison", 'failed_attempt'],
  ['NA', "Echec de livraison, en attente d'instructions pour nouvelle livraison", 'failed_attempt'],
  ['SK', "Colis en attente d'informations complémentaires de votre part", 'exception'],
  // A damaged parcel or one packed too poorly to travel is held until Chronopost deals with it.
  ['S', 'Colis bloqué : colis endommagé ou emballage insuffisant', 'exception'],
  // A parcel held over its customs documents, missing or wrong, until they are supplied: a customs problem.
  ['S', 'Colis bloqué : documents manquants (facture ou documents douaniers)', 'exception'],
  ['S', 'Colis bloqué : documents incorrects (valeur, description marchandise..)', 'exception'],
  // Written with such a hold: the parcel waits for the information asked for before it goes on.
  ['AV', "En attente d'informations complémentaires pour nouvelle livraison", 'exception'],
  // The parcel missed its connection at a hub and goes on with a later transport.
  ['S', 'Colis non connecté', 'in_transit'],
  // A depot expects the parcel to be late, between transit scans: it moves on by itself.
  ['S', 'Retard probable', 'in_transit'],
  // The parcel delayed, between transit scans and without a hold: it moves on by itself.
  ['S', 'Colis retardé', 'in_transit'],
  // A difficulty Chronopost does not name, at its airport hub: the next transit scan follows within hours.
  ['S', 'Difficulté rencontrée', 'in_transit'],
  // A partner's airport screening on the way abroad: the parcel waits, then moves on by itself.
  ['S', 'Colis retardé : contrôle rayon X', 'in_transit'],
  // The two together, with the delay expected: the missed connection after the hub's transit scans.
  ['S', 'Colis non connecté : retard probable de 24h', 'in_transit'],
  // The parcel starts back to the sender. Like other returns under way it stays nonterminal:
  // the return's own scans follow, and its delivery is the return's (see the parser).
  [RETURN_CODE, RETURN_LABEL, 'exception'],
  // A returned parcel leaves the returns centre (CRESA) that took it in, on its way back to the sender.
  ['FC', 'Colis sorti du CRESA', 'in_transit'],
  // The pickup point's holding time ran out with the parcel uncollected: it is no longer there to collect,
  // and the return to the sender (R) follows.
  ['FI', "Fin d'instance", 'exception'],
  // The round found the recipient closed: the delivery is planned again for its next opening day.
  ['BL', "Destinataire fermé, livraison programmée au prochain jour d'ouverture", 'failed_attempt'],
  // The sender called off the hand-over: Chronopost never had the parcel. A new preparation scan can follow.
  ['AN', "Remise du colis annulée par l'expéditeur", 'exception'],
];

const observed = new Map<string, Map<string, ChronopostStage>>();
for (const [code, label, stage] of OBSERVED) observed.set(code, (observed.get(code) ?? new Map<string, ChronopostStage>()).set(label, stage));

const NOTIFICATION = 'Destinataire informé par SMS ou mail';
const INSTRUCTION = 'Instruction de livraison reçue';
// A word on a payment, among the notices to the recipient of a parcel waiting in its destination country.
const PAYMENT = 'Information paiement';
// A hold at an agency, seen at the delivery agency after the delivery was put off to the next Monday.
const HOLD = 'Colis en attente';
// A second parcel number given to a parcel on its way back, at the returns centre that takes it in.
const EXTRA_NUMBER = "Attribution d'un numéro de colis complémentaire";
// A collection that found no parcel to take, or none ready, filed under S: the parcel stays where it was.
const NOT_COLLECTED = 'Colis non collecté, aucun colis à remettre/colis non prêt';
/** Chronopost's notice to the recipient, which providers relay as it is. */
export const CHRONOPOST_NOTIFICATION = NOTIFICATION;

/**
 * A notice to the recipient, a payment notice, the recipient's own delivery instruction, a return's
 * second number, a hold at an agency or a collection that found nothing to take: none moves the parcel.
 */
export function isChronopostNotification(label: string): boolean {
  return label === NOTIFICATION || label === INSTRUCTION || label === PAYMENT || label === EXTRA_NUMBER || label === HOLD
    || label === NOT_COLLECTED;
}

/** The scan that sends the parcel back to its sender. */
export function isReturnToSender(code: string, label: string): boolean {
  return code === RETURN_CODE && label === RETURN_LABEL;
}

/** The courier's drop-off scan, which can follow the pickup point's own arrival scan. */
export function isPickupDropOff(code: string, label: string): boolean {
  return (code === 'RB' && label === 'Colis en cours de livraison au point de retrait')
    || (code === 'IP' && label === 'Colis en instance au point de retrait');
}

/** A pickup point's scan of a parcel at another point than the one planned. */
export function isOtherPickupPoint(code: string, label: string): boolean {
  return code === 'AB' && label === 'Colis mis à disposition dans un point de retrait différent de celui prévu';
}

/** Partner events can reuse codes; the observed wording must agree with the code. */
export function chronopostStage(code: string, label: string): ClassifiedWording {
  const stage = observed.get(code)?.get(label);
  return stage ? { stage, source: 'carrier_map' } : classifyWording(label, 'pending');
}

// Each wording with its stage, where every code that carries it gives the same one.
const WORDED = new Map<string, ChronopostStage | null>();
for (const [, label, stage] of OBSERVED) {
  const key = normalizeStatusWording(label);
  WORDED.set(key, WORDED.has(key) && WORDED.get(key) !== stage ? null : stage);
}

/**
 * A scan of Chronopost's as a universal provider relays it under Chronopost's name, without its
 * code: its own wording, read by this map when every code that carries it agrees on the stage.
 */
export function chronopostRelayedScan(label: string): { stage: ChronopostStage; wording: string } | undefined {
  const stage = WORDED.get(normalizeStatusWording(label));
  return stage ? { stage, wording: label.trim() } : undefined;
}

const GAPS: readonly IntentionalStatusGap[] = [{
  code: 'SM', wording: normalizeStatusWording(NOTIFICATION),
  note: 'A notice to the recipient, not a scan: it keeps the stage the parcel already had.',
}, {
  code: 'CL', wording: normalizeStatusWording(INSTRUCTION),
  note: "The recipient's delivery instruction, not a scan: it keeps the stage the parcel already had.",
}, {
  code: 'PM', wording: normalizeStatusWording(PAYMENT),
  note: 'A payment notice, not a scan: it keeps the stage the parcel already had.',
}, {
  code: 'I', wording: normalizeStatusWording(HOLD),
  note: 'A hold at an agency, which moves nothing: it keeps the stage the parcel already had.',
}, {
  code: 'NN', wording: normalizeStatusWording(EXTRA_NUMBER),
  note: 'A second parcel number for the return, which moves nothing: it keeps the stage the parcel already had.',
}, {
  code: 'S', wording: normalizeStatusWording(NOT_COLLECTED),
  note: 'A collection that found no parcel to take, or none ready, which moves nothing: it keeps the stage the parcel already had.',
}];

// A scan worded for a reader of another language reads as its French (`chronopostWorded`), and one with
// Chronopost's comment in brackets as its label.
const labels = (code: string | null, wording: string): string[] => {
  const read = chronopostFrench(code, wording);
  return read === undefined ? chronopostLabels(wording) : [normalizeStatusWording(read)];
};

/** What the map says about one scan: a code whose observed wording it carries. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    for (const read of labels(code, wording)) {
      for (const [label, stage] of (code ? observed.get(code) : undefined) ?? []) {
        if (normalizeStatusWording(label) === read) return stage;
      }
    }
    return undefined;
  },
  gaps: GAPS,
  gapNote: (code, wording) => GAPS.find((gap) => gap.code === code && labels(code, wording).includes(gap.wording!))?.note,
};
