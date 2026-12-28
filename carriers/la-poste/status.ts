/**
 * La Poste status vocabulary, shared by Colissimo, tracked mail, Chronopost
 * and Delivengo because all four are served by the same unified feed.
 *
 * Each event carries two keys: a coarse `group` (the progress bar step) and a
 * finer `code`. The code wins when it is mapped, the group is the fallback,
 * and the French `label` is consulted last — except for incidents, where the
 * wording always wins, because La Poste keeps an event inside its original
 * group when a delivery fails ("Incident : livraison impossible" arrives with
 * code `DR1`, whose group means "registered").
 *
 * The wording rules run through `core/status`'s shared multilingual classifier
 * first, so a phrasing already mapped for other French carriers stays
 * consistent here; the French-specific list below only covers what that
 * classifier leaves unresolved. Future tenses are deliberately *not* delivery:
 * "votre colis va être livré" is an announcement, not a delivery.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { languageStageStatus, trackingLanguageStage, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { laPosteFrench } from './language.js';

/** Progress-bar groups, the coarse key every event carries. */
export const GROUP_STATUSES = new Map<string, CarrierStatus>([
  ['EXPANN', 'pending'],
  ['ACHNAT', 'in_transit'],
  ['DISARR', 'in_transit'],
  ['DISTOU', 'out_for_delivery'],
  ['DISMAD', 'out_for_delivery'],
  ['DISIECHEC', 'exception'],
  ['DESBAL', 'delivered'],
  ['DESTIN', 'delivered'],
  ['DESLIVD', 'delivered'],
  ['DESPAY', 'delivered'],
  ['AARPAY', 'in_transit'],
  ['RETOUR', 'exception'],
  // The pickup point the recipient chose is unavailable; it outranks the choice's code `MD2` that comes with it.
  ['DISILNA', 'exception'],
]);

/**
 * Event codes that are unambiguous on their own; they outrank the group. `PB1`
 * is a delivery that could not happen that day: parcels word it as "ne peut
 * être livré ce jour ... sera mis en livraison au plus tôt", which reads as a
 * future delivery round, so the code decides. `PB2` is a packaging La Poste
 * strengthened, alone or right after an incident: the parcel goes on. `DO2` is
 * the customs release, whose "il sera livré contre paiement" otherwise reads as
 * an announcement, and `RE1` the decision to send the item back. `MD1` under `DISTOU` is the morning
 * sort into the delivery round: "nous le préparons pour le mettre en
 * livraison" is followed the same day by the delivery, a failed attempt or the
 * pickup point's scan, or repeated the next day when the round left it behind.
 * `MD2` under `DISILIEU` is the recipient's choice of a postal point: the parcel
 * is routed there, and its arrival there is a later scan. `ET2` and `ET3` are an
 * import's crossing: ready to leave the origin territory (`ACHORI`), then in the
 * destination territory (`DISINTAS`, `ACHFR`), groups the map does not read.
 * `ET4`, `ND1`, `DI0` and `DI3` are read by La Poste's own list of its codes: a country
 * crossed on the way, an item it cannot deliver, a bulk delivery and a delay.
 */
export const CODE_STATUSES = new Map<string, CarrierStatus>([
  ['DR1', 'pending'],
  ['PC1', 'in_transit'],
  ['ET1', 'in_transit'],
  ['ET2', 'in_transit'],
  ['ET3', 'in_transit'],
  ['ET4', 'in_transit'],
  ['EP1', 'in_transit'],
  ['MD1', 'out_for_delivery'],
  ['MD2', 'in_transit'],
  ['PB1', 'exception'],
  ['PB2', 'in_transit'],
  ['DO2', 'in_transit'],
  ['ND1', 'exception'],
  ['RE1', 'exception'],
  ['DI0', 'delivered'],
  ['DI1', 'delivered'],
  ['DI3', 'in_transit'],
]);

/**
 * `AG1` arrives under several groups (`DISMAD`, `DISINS`, none for Chronopost)
 * and with several sentences, and means the parcel waits at its pickup point,
 * but for `ROUTED_TO_POINT`; `DO1` is the entry into customs, `DO3` an item customs holds (`DO2` is the release).
 */
const PICKUP_CODE = 'AG1';
/**
 * `AG1` can also announce the way to the point: "La distribution à domicile est actuellement suspendue sur votre
 * secteur. Votre colis va être acheminé vers votre point de retrait habituel.", or "Votre Colissimo ne peut pas vous
 * être livré, il sera mis à disposition dans votre point de retrait". The parcel is not there yet.
 */
const ROUTED_TO_POINT = /\b(?:va|vont|sera|seront|doit|doivent) (?:etre )?(?:achemine(?:e|s|es)? vers|mis(?:e|es)? a disposition dans)\b/;
const CUSTOMS_CODES = new Set(['DO1', 'DO3']);
/** "Non distribuable": no attempt that a next round follows, so not `PB1`'s failed attempt. */
const UNDELIVERABLE_CODE = 'ND1';
const RETURN_CODE = 'RE1';
/** The parcel back with its sender after a return, under the groups that hand it over (`DESLREXP`, `DESMDREXP`). */
const BACK_WITH_SENDER_CODE = 'DI2';
const BACK_WITH_SENDER_GROUPS = new Set(['DESLREXP', 'DESMDREXP']);
/** Duties paid at the door: the scan follows the delivery under its own group. */
const PAID_AT_DELIVERY_GROUP = 'DESPAY';
/**
 * "La réception de votre envoi a bien été confirmée": the recipient's receipt, confirmed days after the delivery under
 * the delivery's own code `DI1`. After a delivery it is a notice on it; without one it is the delivery.
 */
export const RECEIPT_CONFIRMED_GROUP = 'DESCFM';
/**
 * Duties paid online: the release (`DO2` under `AARTAXDOU`) came first and asked for them, so the
 * parcel is on its way to delivery, not back in customs, though the sentence names customs duties.
 */
const PAID_ONLINE_GROUP = 'AARPAY';
/**
 * The pickup point the recipient chose is temporarily unavailable, and La Poste looks for another way to deliver: "Vous
 * aviez choisi une mise à disposition dans un point de retrait, celui-ci est temporairement indisponible." It arrives
 * with the choice's code `MD2`, which alone reads in transit; the parcel waits at no point yet.
 */
const POINT_UNAVAILABLE_GROUP = 'DISILNA';
/** Acceptance at the origin, by La Poste (`PC1`) or its partner abroad (`PC2`). */
const ACCEPTANCE_CODES = new Set(['PC1', 'PC2']);

/** "Adresse incorrecte", "l'adresse de livraison est incomplète", "l'adresse indiquée … est incomplète ou incorrecte". */
const WRONG_ADDRESS = /\badresse\b[^.]{0,60}\b(?:incomplete|incorrecte)\b/;
const BEYOND_CONTROL = 'independante de notre volonte';
/** "Une erreur s'est produite dans l'acheminement de votre colis": La Poste sent the parcel the wrong way. */
const ROUTING_ERROR = /\berreur\b[^.]{0,40}\bacheminement\b/;

/** Lowercase, accent-free form used for every wording comparison. */
export function comparable(value: unknown): string {
  return clean(value)
    .toLocaleLowerCase('fr-FR')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

export function labelStatus(label: string, hasEvents: boolean): CarrierStatus {
  const translated = trackingLanguageStage(label);
  if (translated) return languageStageStatus(translated);
  const value = comparable(label);
  if (['retour', 'incident', 'echec', 'impossible', 'refuse', 'non livre', "n'a pas pu vous etre remis"]
    .some((term) => value.includes(term))) return 'exception';
  if (['tournee', 'en cours de livraison', 'distribution ce jour']
    .some((term) => value.includes(term))) return 'out_for_delivery';
  if (['va etre livre', 'sera livre', 'doit etre livre', 'pret a etre livre']
    .some((term) => value.includes(term))) return 'in_transit';
  if (
    /^(?:livre|livree|livres|livrees)\b/.test(value)
    || /\b(?:a ete|est) (?:livre|livree|livres|livrees)\b/.test(value)
    || /\b(?:colis|courrier|envoi|pli) (?:livre|livree|livres|livrees)\b/.test(value)
    || ['livraison effectuee', 'remis au destinataire', 'distribue']
      .some((term) => value.includes(term))
  ) return 'delivered';
  if (hasEvents || ['transit', 'acheminement', 'pris en charge', 'arrive']
    .some((term) => value.includes(term))) return 'in_transit';
  if (['annonce', 'information recue', 'prepare']
    .some((term) => value.includes(term))) return 'pending';
  return 'unknown';
}

/** The status for one event: explicit incident wording, then code, then group, then wording. */
export function eventStatus(
  group: string,
  code: string,
  label: string,
  hasEvents: boolean,
): CarrierStatus {
  // `PB1` "n'a pas pu être distribué ce jour en raison d'une situation indépendante de notre volonté": La Poste's
  // own delay, after the sort into the round, not an attempt at the door; the round comes back as soon as it can.
  if (code.toLocaleUpperCase('en-US') === 'PB1' && comparable(label).includes(BEYOND_CONTROL)) return 'in_transit';
  if (group.toLocaleUpperCase('en-US') === POINT_UNAVAILABLE_GROUP) return 'exception';
  const described = labelStatus(label, false);
  if (described === 'exception') return described;
  return CODE_STATUSES.get(code.toLocaleUpperCase('en-US'))
    ?? GROUP_STATUSES.get(group.toLocaleUpperCase('en-US'))
    ?? (described !== 'unknown' ? described : labelStatus(label, hasEvents));
}

/**
 * The stage for one event; returns and pickup readiness are recognized before the status. A return
 * ends with the parcel back with its sender (`DI2`, or wording that says so). Until then, the decision
 * to send it back (`RE1`), the return group and any other return wording leave it open, as the shared
 * rules read a return under way: an exception.
 */
export function eventStage(group: string, code: string, label: string): Stage {
  const normalizedGroup = group.toLocaleUpperCase('en-US');
  const normalizedCode = code.toLocaleUpperCase('en-US');
  const value = comparable(label);
  const worded = trackingLanguageStage(label);
  if (normalizedCode === BACK_WITH_SENDER_CODE || BACK_WITH_SENDER_GROUPS.has(normalizedGroup) || worded === 'returned') return 'returned';
  if (normalizedGroup === 'RETOUR' || normalizedCode === RETURN_CODE || value.includes('retour')) return 'exception';
  // The pickup point the recipient chose is unavailable, though the sentence names the choice of a pickup point.
  if (normalizedGroup === POINT_UNAVAILABLE_GROUP) return 'exception';
  if (normalizedCode === PICKUP_CODE && normalizedGroup !== 'DISMAD' && worded !== 'failed_attempt' && ROUTED_TO_POINT.test(value)) return 'in_transit';
  // A missed delivery announces the pickup point the parcel is sent to next.
  if (worded !== 'failed_attempt' && (
    normalizedGroup === 'DISMAD'
    || normalizedCode === PICKUP_CODE
    || worded === 'ready_for_pickup'
    || ['disponible au point de retrait', 'disponible en point relais', 'attend au relais']
      .some((term) => value.includes(term))
  )) return 'ready_for_pickup';
  // A carrier-reported problem that is neither a missed attempt nor a return.
  if (['incident', 'anomalie', 'avarie', 'endommage', 'refuse'].some((term) => value.includes(term)) || WRONG_ADDRESS.test(value)
    || ROUTING_ERROR.test(value)) return 'exception';
  if (normalizedGroup === PAID_AT_DELIVERY_GROUP) return 'delivered';
  if (normalizedGroup === PAID_ONLINE_GROUP) return 'in_transit';
  if (CUSTOMS_CODES.has(normalizedCode) || worded === 'customs') return 'customs';
  if (normalizedCode === UNDELIVERABLE_CODE) return 'exception';
  const status = eventStatus(normalizedGroup, normalizedCode, label, true);
  if (status === 'pending') return 'registered';
  if (status === 'out_for_delivery') return 'out_for_delivery';
  if (status === 'delivered') return 'delivered';
  if (status === 'exception') return 'failed_attempt';
  if (ACCEPTANCE_CODES.has(normalizedCode)) return 'accepted';
  return 'in_transit';
}

/** The codes the map reads on their own, beside those of `CODE_STATUSES`. */
const KNOWN_CODES = new Set([...CODE_STATUSES.keys(), PICKUP_CODE, ...CUSTOMS_CODES, BACK_WITH_SENDER_CODE, ...ACCEPTANCE_CODES]);

/**
 * What the map says about one scan. Its provider code is `GROUP/CODE`, or the
 * group or the code alone. The answer covers the groups and codes the map
 * reads; under keys it does not know, a scan's stage comes from its wording
 * and a default, which stay open for review.
 */
export const statusMap: CarrierStatusMap = {
  stage: (providerCode, wording) => {
    const keys = (providerCode ?? '').toLocaleUpperCase('en-US').split('/');
    const single = keys.length === 1 ? keys[0]! : null;
    const group = single === null ? keys[0]! : KNOWN_CODES.has(single) ? '' : single;
    const code = single === null ? keys.slice(1).join('/') : KNOWN_CODES.has(single) ? single : '';
    // A scan worded for a reader of another language reads as its French (`laPosteWorded`).
    return GROUP_STATUSES.has(group) || KNOWN_CODES.has(code) ? eventStage(group, code, laPosteFrench(providerCode, wording) ?? wording) : undefined;
  },
  gaps: [],
};
