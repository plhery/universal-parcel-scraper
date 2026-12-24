/**
 * Mondial Relay status vocabulary.
 *
 * The tracking endpoint carries no status code: every state is French prose,
 * in `SuiviContextuel` (the headline), in each event's `Libelle`, and in the
 * `SuiviParEtapes` milestone labels. Matching is therefore done on
 * accent-folded, punctuation-free phrases so that "Retour à l'expéditeur",
 * "retour a l expediteur" and "RETOUR A L'EXPEDITEUR" are one entry.
 *
 * Phrases are grouped most specific first: a return and a failed delivery both
 * mention "livraison", and a pickup that has happened must outrank the parcel
 * merely being available. Wording that matches nothing yields `unknown` with an
 * `in_transit` stage placeholder, which the adapter only uses as an event stage
 * when a more specific source has already set the shipment status.
 */
import type { CarrierEvent } from '../../core/result/index.js';
import { classifyWording, type ClassifiedStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { readAnnouncedReturn } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as inpostStatusMap } from '../inpost/status.js';
import { mondialRelayFrench } from './language.js';

/** Fold a French label to the form the phrase lists are written in. */
export function comparableText(value: string): string {
  return value
    .toLocaleLowerCase('fr-FR')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The parcel starts back to its sender, who has it only once the merchant receives it. */
const RETURN_START = [
  'retour a l expediteur', 'retourne a l expediteur', 'retour expediteur', 'retour vers l expediteur', 'retour en cours',
  // The relay's wait ended or the sender called the parcel back.
  'mise en retour du colis',
] as const;

/** Ordered rules; the first phrase that appears in the folded label wins. */
export const MONDIAL_RELAY_WORDING: readonly { phrases: readonly string[]; classified: ClassifiedStatus }[] = [
  {
    phrases: RETURN_START,
    classified: { status: 'exception', stage: 'exception' },
  },
  {
    // The sender took the parcel back, before or after its trip.
    phrases: ['repris par l expediteur', 'rendu a l exp'],
    classified: { status: 'exception', stage: 'returned' },
  },
  {
    // "Mise en instance" holds the parcel at its depot: after a round nobody answered, or until the
    // agreed day or the next departure, which are no problem. Any other reason is one, below.
    phrases: ['mise en instance client absent', 'presentation client absent'],
    classified: { status: 'exception', stage: 'failed_attempt' },
  },
  {
    phrases: ['mise en instance rdv pris', 'mise en instance reste a quai'],
    classified: { status: 'in_transit', stage: 'in_transit' },
  },
  {
    // Carrier-reported problems that are neither a missed attempt nor a return.
    phrases: [
      'anomalie', 'incident', 'adresse incorrecte', 'colis endommage',
      'colis refuse', 'colis perdu',
      'mise en instance', 'avarie', 'refus du colis par le client', 'colis hors norme', 'egare mondial relay', 'egare sur agence',
      // Not where a relay, a locker or an inventory should have it.
      'absent du casier', 'declare absent par le relais', 'absent lors de l inventaire',
      // Called off by its sender.
      'annulation du colis', 'annulation par l expediteur', 'annulation d une demande de prise en charge', 'envoi annule par l expediteur',
      'sollicitation pour choix d un relais', 'attente reouverture du point relais',
      // The relay could not take the parcel, which waits for the customer to choose another one.
      'sollicitation client pour replace', 'client sollicite pour replacer le colis',
      // Mondial Relay looks for the parcel.
      'une recherche est en cours concernant votre colis', 'une enquete est actuellement en cours', 'des investigations complementaires sont en cours',
    ],
    classified: { status: 'exception', stage: 'exception' },
  },
  {
    phrases: ['echec de livraison', 'livraison impossible', 'n a pas pu etre livre'],
    classified: { status: 'exception', stage: 'failed_attempt' },
  },
  {
    phrases: [
      'retire par le destinataire', 'retrait effectue', 'remis au destinataire',
      'livraison effectuee au destinataire', 'colis livre au destinataire',
      // The merchant received the parcel: "Votre colis a été livré à l'enseigne." See `MERCHANT_DELIVERY`.
      'livre a l enseigne',
    ],
    classified: { status: 'delivered', stage: 'delivered' },
  },
  {
    phrases: [
      'disponible dans votre point relais', 'disponible au point relais',
      'disponible dans votre locker', 'disponible au locker',
      'disponible au point de retrait', 'disponible en consigne',
      'vous attend au point relais', 'vous attend dans le locker', 'pret a etre retire',
      // The locker countdown: "5 jours restants pour retirer le colis en Locker".
      'restants pour retirer', 'restant pour retirer',
      // The messages to the recipient: "Email / Colis disponible au relais", "… au relais de substitution".
      'disponible au relais', 'disponible a l accueil du point relais', 'disponible pour le consommateur',
    ],
    classified: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  },
  {
    phrases: [
      'en cours de livraison', 'livraison en cours', 'en cours de distribution',
      'en cours de mise a disposition',
    ],
    classified: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  },
  {
    phrases: [
      'information transmise par l expediteur', 'en cours de preparation par l expediteur',
      'en preparation chez l expediteur', 'etiquette creee', 'colis enregistre',
      // The label's order, and the merchant's own scan as the parcel leaves its warehouse.
      'demande de prise en charge', 'entrepot du client',
    ],
    classified: { status: 'pending', stage: 'registered' },
  },
  {
    // Each logistics site the parcel passes logs its own "prise en charge":
    // movement between hubs, after the hand-in at a relay or locker.
    phrases: [
      'prise en charge de votre colis sur notre site', 'pris en charge sur le site',
      'prise en charge en agence', 'prise en charge par agence', 're etiquetage colis',
    ],
    classified: { status: 'in_transit', stage: 'in_transit' },
  },
  {
    // Physical acceptance by the carrier, which is not the same event as the
    // shipper announcing the parcel electronically.
    phrases: ['pris en charge', 'prise en charge'],
    classified: { status: 'in_transit', stage: 'accepted' },
  },
  {
    phrases: [
      'en cours d acheminement', 'en transit', 'arrive sur l agence', 'arrive a l agence',
      'arrive au centre', 'depart de l agence', 'expedie vers', 'achemine vers',
      'expedie depuis', 'en cours de traitement sur le site', 'en route vers le point de livraison',
      // The other relay the customer chose: the parcel goes on to it.
      'relais de substitution',
      // On its way to the relay or locker, between depots, or on the way back from a wrong one.
      'en route vers le point de retrait', 'en route vers votre point de retrait', 'en chemin vers votre p relais', 'en tournee de livraison au relais', 'mise en tournee distribution', 'mise en traction',
      'vers la mauvaise agence', 'devoye de tournee',
      // Mondial Relay lists it among its deliveries, but a partner's driver has the parcel.
      'remis au chauffeur partenaire',
    ],
    classified: { status: 'in_transit', stage: 'in_transit' },
  },
];

/** Lines listed among the scans that move nothing: the parcel keeps the stage of the scan before them. */
const NOTICES: readonly { phrases: readonly string[]; about: string }[] = [
  {
    // "Nous avons bien pris en charge de votre demande, une réponse vous sera apportée prochainement sur votre
    // suivi/ici." takes up the request, not the parcel. "Suite à analyse de votre dossier, … votre demande a été
    // clôturée et n'a pas pu être acceptée." closes it.
    phrases: ['pris en charge de votre demande', 'votre demande a ete cloturee', 'demande sav', 'reponse sav'],
    about: 'The receipt or the closing of a request about the parcel: it is about the request, not the parcel',
  },
  {
    phrases: ['echec de notification', 'notification sur application', 'enquete de satisfaction', 'consigne supplementaire'],
    about: 'A message or an instruction about the parcel, not a scan of it',
  },
  {
    phrases: ['colis a ne pas rembourser'],
    about: 'A warning to the merchant about the refund',
  },
  {
    // "Déclaré livré par le Point relais, à confirmer", "Déclaré livré (sans signature), à confirmer".
    phrases: ['declare livre'],
    about: 'A delivery someone declared, which Mondial Relay has still to confirm',
  },
  {
    phrases: ['lu lors de l inventaire'],
    about: 'An inventory found the parcel where it already was',
  },
];
const noticeOf = (description: string) => {
  const value = comparableText(description);
  return NOTICES.find(({ phrases }) => phrases.some((phrase) => value.includes(phrase)));
};
export const isNotice = (description: string): boolean => Boolean(noticeOf(description));

/**
 * A delivery that does not say who received the parcel, as the app's headline for a delivered one, the one word
 * "Livré". It can come an hour before the delivery scan is listed, and stays over the scans a parcel gets after its
 * delivery. Matched whole: "n'a pas pu être livré" holds it.
 */
const BARE_DELIVERY: ReadonlySet<string> = new Set(['livre', 'colis livre']);

/** Labels matched whole, since longer sentences that hold them can say the contrary. */
const WHOLE_LABELS: ReadonlyMap<string, ClassifiedStatus> = new Map<string, ClassifiedStatus>([
  ...[
    ...BARE_DELIVERY, 'livraison au destinataire', 'livraison au destinataire avec code pin', 'livraison au destinataire sans code pin',
    'livraison a un tiers voisin gardien', 'livraison chez de gardien', 'colis avec contre remboursement livre en attente d encaissement',
  ].map((label) => [label, { status: 'delivered', stage: 'delivered' }] as const),
  // Stolen.
  ['vol', { status: 'exception', stage: 'exception' }],
]);

/** The status and stage a Mondial Relay label denotes. */
export function classifyStatus(description: string): ClassifiedStatus {
  const value = comparableText(description);
  if (isNotice(description)) return { status: 'unknown', stage: 'in_transit' };
  const whole = WHOLE_LABELS.get(value);
  if (whole) return whole;
  for (const rule of MONDIAL_RELAY_WORDING) {
    if (rule.phrases.some((phrase) => value.includes(phrase))) return rule.classified;
  }
  return { status: 'unknown', stage: 'in_transit' };
}

/**
 * The merchant receiving the parcel. A return has its own number, addressed to the merchant, and
 * on it this is the delivery; on a parcel whose own history started a return it is the parcel
 * back with its sender.
 */
const MERCHANT_DELIVERY = 'livre a l enseigne';
export const isMerchantDelivery = (description: string): boolean => comparableText(description).includes(MERCHANT_DELIVERY);

/**
 * Reads the scans after one that starts a return as the way back, in place, newest first: a logistics
 * site is the return under way, and the merchant's receipt its end. A delivery to the recipient gives
 * the return up, as does a round or a wait at a relay before any site. Returns whether the return stands.
 */
export function readWayBack(scans: readonly { event: CarrierEvent; classified: ClassifiedStatus }[]): boolean {
  const staged = scans.filter(({ event }) => event.stage);
  for (const { event } of staged) {
    const wording = comparableText(event.description ?? '');
    if (RETURN_START.some((phrase) => wording.includes(phrase))) event.return_state = 'under_way';
  }
  const back = readAnnouncedReturn(staged.map(({ event }) => event), {
    starts: (event) => event.return_state === 'under_way',
    shows: (event) => Boolean(event.location) || isMerchantDelivery(event.description ?? ''),
    toRecipient: (event) => event.stage === 'delivered' && !isMerchantDelivery(event.description ?? ''),
  });
  for (const scan of staged) {
    if (scan.event.stage !== scan.classified.stage) scan.classified = { status: 'exception', stage: scan.event.stage as Stage };
  }
  return back;
}

const OVERTAKES: ReadonlySet<Stage> = new Set<Stage>(['out_for_delivery', 'ready_for_pickup', 'failed_attempt', 'exception']);

/**
 * Whether the newest scan is past a headline that still has the parcel on its way: it is on its round, waits at its
 * pickup point ("8 jours restants pour retirer le colis en Point Relais"), its delivery was missed, or Mondial Relay looks for it.
 */
export function headlineBehind(headline: string, scans: readonly ClassifiedStatus[], back: boolean): boolean {
  return !back && scans[0] !== undefined && OVERTAKES.has(scans[0].stage) && classifyStatus(headline).status === 'in_transit';
}

/** The words of the newest scan with a stage, of scans newest first. */
export const newestStaged = (scans: readonly { event: Pick<CarrierEvent, 'description' | 'stage'> }[]): string =>
  scans.find(({ event }) => event.stage)?.event.description ?? '';

/**
 * The headline's status over the scans, newest first, on the website and in the app alike. The
 * merchant's receipt of a parcel on its way back (`readWayBack`) ends that return, and so does the
 * app's "Livré", which does not say who received the parcel; a headline that names a movement leaves
 * the way back to the scans. The headline names
 * the leg to the agency from the drop-off on, before the courier collects the parcel at the relay
 * or locker, and can do so before the drop-off's scan is listed: over a newest scan that is the
 * drop-off or the label, that scan's stage stays, so the result is never a step ahead of every scan.
 * The website's headline can also lag its own scans, still reading "Colis pris en charge par Mondial
 * Relay" after a hub's scans while the app already reads the leg to the relay: over a newest scan in
 * transit, a headline that reads the parcel taken in or announced gives way to that scan. So does one that
 * reads it delivered at its hand-over to another network, and one in transit behind the parcel's newest scan
 * (`headlineBehind`).
 */
export function headlineStatus(headline: string, scans: readonly ClassifiedStatus[], back: boolean): ClassifiedStatus {
  const classified = classifyStatus(headline);
  if (closesHandover(headline, scans)) return scans[0]!;
  const unnamed = BARE_DELIVERY.has(comparableText(headline));
  if (back && classified.stage === 'delivered' && (isMerchantDelivery(headline) || unnamed)) {
    return { status: 'exception', stage: 'returned' };
  }
  const newest = scans[0];
  if (back && newest && classified.stage !== 'delivered') return newest;
  if (headlineBehind(headline, scans, back)) return newest!;
  if (classified.stage === 'in_transit' && (newest?.stage === 'accepted' || newest?.stage === 'registered')) return newest;
  return (classified.stage === 'accepted' || classified.stage === 'registered') && newest?.stage === 'in_transit' ? newest : classified;
}

const LAST_LEG = 'colis en route vers le point de livraison';
const DELIVERY = 'colis livre au destinataire';
const HANDOVER: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };
const HANDOVER_MS = 2 * 60_000;
const SITE_MS = 60 * 60_000;

/**
 * A parcel for another network's last mile leaves its hub with "Colis en route vers le point de livraison" and, by
 * the next minute, "Colis livré au destinataire": the hand-over to that network, which goes on listing its own sites
 * and its delivery days later. Nobody receives a parcel two minutes after it left a site that took it in within the
 * hour, so that scan is a move, the first of the parcel's only: a later one is that network's delivery. On a home
 * delivery the departure is the round and is left alone.
 */
export function readHandovers(
  scans: readonly { event: Pick<CarrierEvent, 'description' | 'stage' | 'stage_source'>; classified: ClassifiedStatus; timestamp: number }[],
): void {
  const before = (at: number, within: number, matches: (description: string, stage: string) => boolean) => scans
    .some(({ event, classified, timestamp }) => timestamp <= at && at - timestamp <= within && matches(event.description ?? '', classified.stage));
  const deliveries = scans.filter(({ event }) => comparableText(event.description ?? '') === DELIVERY);
  const first = Math.min(...deliveries.map(({ timestamp }) => timestamp));
  for (const scan of deliveries) {
    if (scan.timestamp - first <= HANDOVER_MS && before(scan.timestamp, HANDOVER_MS, (text, stage) => comparableText(text) === LAST_LEG && stage === 'in_transit')
      && before(scan.timestamp, SITE_MS, (text) => scanSite(text) !== '')) {
      scan.classified = HANDOVER;
      // The stage of the departure before it, not the map's for these words.
      Object.assign(scan.event, { stage: HANDOVER.stage, stage_source: 'none' });
    }
  }
}

/** Whether a scan's status is the hand-over's (`readHandovers`), whose words say delivered. */
export const isHandover = (classified: ClassifiedStatus): boolean => classified === HANDOVER;

/**
 * Whether the headline, "Livré" or the scan's own words, only repeats a hand-over (`readHandovers`), no scan being a
 * delivery. Another one that reads the parcel delivered, as collected by its recipient, says more and stands.
 */
export const closesHandover = (headline: string, scans: readonly ClassifiedStatus[]): boolean => scans.some(isHandover)
  && (BARE_DELIVERY.has(comparableText(headline)) || comparableText(headline) === DELIVERY) && !scans.some((scan) => scan.stage === 'delivered' || scan.stage === 'returned');
const LAST_LEG_NOTE = 'Out for delivery when the out-for-delivery milestone is dated at it, as on a home delivery, else movement: the stored scan does not keep the milestone.';
const OUT_FOR_DELIVERY: ClassifiedStatus = { status: 'out_for_delivery', stage: 'out_for_delivery' };

/**
 * A scan's status, given the instants of the reached milestones whose label
 * reads out for delivery. On a home delivery the carrier dates that milestone
 * at the scan that sends the parcel "en route vers le point de livraison": the
 * door, there. Only that scan, at that instant, reads out for delivery.
 */
export function classifyScan(description: string, timestamp: number, outForDelivery: ReadonlySet<number>): ClassifiedStatus {
  return comparableText(description) === LAST_LEG && outForDelivery.has(timestamp)
    ? OUT_FOR_DELIVERY
    : classifyStatus(description);
}

/**
 * The logistics site a scan names, the only place a scan states: "Prise en
 * charge de votre colis sur notre site logistique de METZ.", "Colis en cours
 * de traitement sur le site METZ", "Colis expédié depuis le site METZ". A
 * site's name can start with its code ("MI3 - …"). A site the parcel is sent
 * towards is not where the scan happened, and "le site logistique" without
 * "de" names none.
 */
export function scanSite(description: string): string {
  const site = /\b(?:sur notre|sur le|depuis le) site (?:logistique de )?(\p{L}[\p{L}\p{M}\p{N} '’-]{1,58}?)\s*\.?$/iu
    .exec(description)?.[1]?.trim() ?? '';
  return /^logistique\b/i.test(site) ? '' : site;
}

/**
 * A scan's wording without the dangling "de" the carrier leaves when it has no
 * site name: "… sur notre site logistique de ." reads "… sur notre site
 * logistique.".
 */
export function scanWording(description: string): string {
  return description.replace(/(\bsite(?: logistique)?) de\s*\.?$/iu, '$1.');
}

/**
 * `SuiviParEtapes` milestone numbers, used only when no wording on the
 * shipment classified. The numbers are positions on the page's own progress
 * bar, so they are read as "at least this far".
 */
export function milestoneNumberStatus(number: number): ClassifiedStatus {
  if (number >= 5) return { status: 'delivered', stage: 'delivered' };
  if (number === 4) return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
  if (number >= 2) return { status: 'in_transit', stage: 'in_transit' };
  return { status: 'pending', stage: 'registered' };
}

/**
 * InPost Spain's event codes: creation (CRE), first mile (FMD), the network
 * (MMD), last mile (LMD) and end of life (EOL), each with its own Spanish
 * label. The page's bundle lists more codes than these, without meanings.
 */
const INPOST_SPAIN_CODES: ReadonlyMap<string, Stage> = new Map([
  ['CRE.1001', 'registered'],
  // Prepared, waiting for a courier to collect it from the sender.
  ['FMD.1001', 'registered'],
  ['FMD.1002', 'accepted'],
  ['MMD.1001', 'in_transit'],
  ['MMD.1004', 'in_transit'],
  ['LMD.1001', 'in_transit'],
  // At the last depot, before the Punto Pack or locker shows it ready.
  ['LMD.1002', 'in_transit'],
  ['LMD.1004', 'ready_for_pickup'],
  ['EOL.1001', 'delivered'],
] as const);

/** InPost Spain's milestones that hold only movement. */
const MOVEMENT_MILESTONES = new Set(['IN_TRANSIT', 'IN_TRANSIT_LAST_MILE']);

/** The page's headline milestones, for a parcel none of whose scans has a stage. */
const HEADLINE_MILESTONES: ReadonlyMap<string, Stage> = new Map([
  ['AT_THE_ORIGIN', 'registered'],
  ['IN_TRANSIT', 'in_transit'],
  ['IN_TRANSIT_LAST_MILE', 'in_transit'],
  ['AWAITING_COLLECTION', 'ready_for_pickup'],
  ['DELIVERED', 'delivered'],
] as const);

/** An InPost Spain scan's stage: its code, else the shared wording rules, else a movement milestone. */
export function inpostSpainStage(code: string, label: string, milestone: string): ClassifiedWording | null {
  const mapped = INPOST_SPAIN_CODES.get(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(label, 'in_transit');
  if (worded.source !== 'none') return worded;
  return MOVEMENT_MILESTONES.has(milestone) ? { stage: 'in_transit', source: 'milestone' } : null;
}

/** The stage of the page's headline milestone; a return or a failed delivery has none here. */
export function inpostSpainHeadlineStage(milestone: string): Stage | undefined {
  return HEADLINE_MILESTONES.get(milestone);
}

/**
 * What the map says about one scan. Mondial Relay's own scans carry no code, so their French
 * wording stages them, a Spanish or Portuguese one read back as its French; the last leg is out for delivery only when a milestone is dated at it,
 * which the stored scan does not keep. InPost Spain's scans carry their code, staged as its
 * page's parser stages them, save by the milestone the stored scan does not keep either. The
 * last mile InPost's hub adds keeps its English wording without the code, read as InPost's map
 * reads it.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (code) return inpostSpainStage(code, wording, '')?.stage;
    const french = mondialRelayFrench(wording) ?? wording;
    if (comparableText(french) === LAST_LEG) return undefined;
    const classified = classifyStatus(french);
    return classified.status === 'unknown' ? inpostStatusMap.stage('', wording) : classified.stage;
  },
  gaps: [{ wording: LAST_LEG, note: LAST_LEG_NOTE }],
  gapNote: (code, wording) => {
    if (code) return undefined;
    const french = mondialRelayFrench(wording) ?? wording;
    if (comparableText(french) === LAST_LEG) return LAST_LEG_NOTE;
    const notice = noticeOf(french);
    return notice && `${notice.about}, so the parcel keeps the stage of the scan before it.`;
  },
};
