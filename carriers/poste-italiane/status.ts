/**
 * Poste Italiane status vocabulary.
 *
 * DoveQuando has no per-event status code: `statoLavorazione` is Italian prose,
 * so the map matches on normalized wording (whitespace collapsed, lower-cased
 * with the `it-IT` locale). The vocabulary is explicitly still being observed,
 * so unmapped wording yields no stage at all: the sync classifies it and
 * records where the final stage came from, rather than this map guessing.
 *
 * Provenance: derived from the prior-art client
 * https://github.com/ha-parcel-integrations/ha-poste-italiane (MIT), whose
 * success vocabulary was confirmed against a real parcel on 2026-08-24; the
 * ASCII-apostrophe delivered variant was observed live on 2026-09-11.
 */
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as sengiExpressStatusMap } from '../sengi-express/status.js';

/** Collapse whitespace and lower-case with the Italian locale, as the map expects. */
export function normalizePosteItalianeWording(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('it-IT') : '';
}

/**
 * The milestone the official page heads a movement with, by the movement's `box`
 * (`boxConstants` in the page's results controller).
 */
const BOX_LABELS = new Map([
  ['2', 'Presa in carico'], ['3', 'In transito'], ['4', 'In consegna'], ['5', 'Consegnata'], ['6', 'In restituzione al mittente'],
]);

/** The ends of sentences whose start the box gives, as registered mail words its movements. */
const FRAGMENT = /^(?:da un nostro operatore\b|a seguito di acquisto\b|con successo\b|presso il paese estero\b|all['’]estero$|in data$)/u;

/**
 * A movement's wording as a sentence. Registered mail gives only the end of one:
 * "da un nostro operatore presso l'Ufficio Postale" follows the box's label, and
 * "in data" leads in the date the page prints after it. The movement reads as the
 * label and the rest, without that lead-in, since its time carries the date. Other
 * wording, or a fragment without a known box, stays as it is.
 */
export function posteItalianeMovementWording(wording: string, box: unknown): string {
  const label = typeof box === 'string' || typeof box === 'number' ? BOX_LABELS.get(String(box).trim()) : undefined;
  if (!label || !FRAGMENT.test(normalizePosteItalianeWording(wording))) return wording;
  const rest = wording.replace(/\s*\bin data$/iu, '').trim();
  return rest ? `${label} ${rest}` : label;
}

/** Every sentence a fragment can become, one per box: how a stored fragment reads now. */
export function posteItalianeMovementWordings(wording: string): string[] {
  return [...BOX_LABELS.keys()].map(box => posteItalianeMovementWording(wording, box)).filter(sentence => sentence !== wording);
}

/**
 * The movement that sends the parcel back: its sender has it only once a delivery on that way says so. Poste's legend
 * gives "Resa al mittente" for a parcel it could not deliver, still followed on its way back or never given back.
 */
export function posteItalianeStartsReturn(wording: string | undefined): boolean {
  return /^(?:in restituzione|resa) al mittente\b/u.test(normalizePosteItalianeWording(wording));
}

/** The stage and status for one `statoLavorazione`, or undefined when unmapped. */
export function classifyPosteItalianeStatus(rawWording: unknown): ClassifiedStatus | undefined {
  const value = normalizePosteItalianeWording(rawWording);
  if (!value) return undefined;
  // Dropped off at a Punto Poste, or taken in by one of Poste's operators at a post office counter or
  // from the sender's home, also on its own line: the parcel itself is in Poste's hands.
  if (value.startsWith('la spedizione è stata presa in carico presso il punto poste')
    || value.startsWith('la spedizione è stata presa in carico da un nostro operatore')
    || value.startsWith('presa in carico da un nostro operatore')
    || value === 'da un nostro operatore' || value.startsWith('da un nostro operatore presso')) return { status: 'in_transit', stage: 'accepted' };
  // A purchase on poste.it, and the bare line, which names no intake.
  if (value.startsWith('la spedizione è stata presa in carico')
    || value === 'presa in carico a seguito di acquisto da poste.it'
    || value === 'a seguito di acquisto da poste.it') return { status: 'pending', stage: 'registered' };
  // Registered mail's movements under the page's labels (`posteItalianeMovementWording`).
  if (value === 'in transito' || value === 'in transito presso il paese estero'
    || value === 'in transito all’estero' || value === 'in transito all\'estero') return { status: 'in_transit', stage: 'in_transit' };
  if (value === 'in consegna') return { status: 'out_for_delivery', stage: 'out_for_delivery' };
  if (value === 'consegnata con successo' || value === 'consegnata') return { status: 'delivered', stage: 'delivered' };
  if (value.startsWith('la spedizione è in transito')
    || value.startsWith('completata la fase di verifica per lo svincolo')
    || value.startsWith('consegna non andata a buon fine')) {
    return value.startsWith('consegna non andata a buon fine')
      ? { status: 'exception', stage: 'failed_attempt' }
      : { status: 'in_transit', stage: 'in_transit' };
  }
  // The international processing centre's checks for the customs release, which "completata la fase di verifica per lo
  // svincolo" ends.
  if (value === 'in attesa di sdoganamento'
    || value.startsWith('sono in corso verifiche presso il centro di lavorazione internazionale per lo svincolo')) {
    return { status: 'in_transit', stage: 'customs' };
  }
  // Held at customs: the papers for the clearance are incomplete, and the recipient is to be contacted for them.
  if (value.startsWith('da verifiche presso il centro di lavorazione internazionale la documentazione per lo svincolo risulta incompleta')) {
    return { status: 'exception', stage: 'customs' };
  }
  // A round that failed, with the working day the next one starts from: not that coming round.
  if (value.startsWith('non è stato possibile effettuare la consegna')) return { status: 'exception', stage: 'failed_attempt' };
  if (posteItalianeStartsReturn(value)) return { status: 'exception', stage: 'exception' };
  // The same failed round, with its reason after "per": the parcel waits for word on the next one.
  if (value.startsWith('la spedizione è in attesa di istruzioni a seguito del tentativo di consegna non andato a buon fine')) {
    return { status: 'exception', stage: 'failed_attempt' };
  }
  // Held for the sender's instructions, after the recipient refused the parcel or for another reason the line gives:
  // it goes out again or back only on the sender's word.
  if (value.startsWith('la spedizione è in attesa di istruzioni da parte del mittente')) return { status: 'exception', stage: 'exception' };
  // "Soon available for collection", alone or with the time to collect it in ("entro i termini indicati sull'avviso"):
  // the parcel is on its way to the point that will hold it, in transit a minute later.
  if (value.startsWith('a breve disponibile per il ritiro')) return { status: 'in_transit', stage: 'in_transit' };
  // A round planned from the next working day after the date the line gives.
  if (value.startsWith('la spedizione sarà in consegna')) return { status: 'in_transit', stage: 'in_transit' };
  // The locker is not available, before any round: the parcel waits for the next working day's.
  if (value.startsWith('la spedizione è in gestione per locker non disponibile e sarà consegnata')) return { status: 'in_transit', stage: 'in_transit' };
  // Registered mail held at a post office from the date the line gives, also worded without its subject.
  if (/^disponibile per il ritiro presso l['’]ufficio postale\b/.test(value)) return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
  if (value.startsWith('la spedizione sarà disponibile per il ritiro')) return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
  switch (value) {
    case 'la spedizione è in consegna':
      return { status: 'out_for_delivery', stage: 'out_for_delivery' };
    case 'la spedizione è stata consegnata':
    // ASCII-apostrophe variant observed live on a delivered parcel.
    case "la spedizione e' stata consegnata":
    case 'con successo in data':
    // A letter its recipient opened online, which no post office hands over any more.
    case 'ritirata in digitale':
      return { status: 'delivered', stage: 'delivered' };
    case 'all’estero':
    case 'all\'estero':
    case 'presso il paese estero in data':
    case 'in data':
    // Registered mail's international processing centre, on its own line.
    case 'presso il centro di lavorazione internazionale':
    // Out of Italy, for a post abroad to take over.
    case 'in transito presso il centro di lavorazione internazionale':
    // The delivering office preparing the parcel for a round, with the movement in transit at the same time.
    case 'in lavorazione per la consegna':
    // SDA's row in a provider's copy, at the delivering office before the round.
    case 'in attesa di consegna secondo i tempi previsti':
      return { status: 'in_transit', stage: 'in_transit' };
    // Held for checks on the parcel, with or without the delivery they hold up. No round failed: they come before any.
    case 'sono in corso verifiche sulla spedizione':
    case 'sono in corso delle verifiche sulla spedizione. contatta assistenza':
    case 'sono in corso delle verifiche, la spedizione al momento non può essere consegnata':
      return { status: 'exception', stage: 'exception' };
    case 'disponibile per il ritiro dal giorno lavorativo successivo alla data indicata':
    // A parcel left at a PuntoPoste or locker, to collect within the time the notice gives.
    case 'disponibile per il ritiro entro i termini indicati su sms/email':
    // Held for collection by the post that delivers it abroad.
    case 'disponibile per il ritiro presso la sede dell\'operatore estero':
    case 'disponibile per il ritiro presso la sede dell’operatore estero':
      return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
    default:
      return undefined;
  }
}

/**
 * A Punto Poste's or a Punto Poste-Locker's intake after a pickup notice: the courier taking back
 * a parcel its recipient did not collect in time, which then goes back to the sender. It is worded
 * as the sender's drop-off there, so only the scans before it tell the two apart. Its own box is
 * intake (2), and the envelope's `stato` falls back to it.
 */
export function posteItalianeUncollected(wording: string, waited: boolean): ClassifiedStatus | undefined {
  return waited && normalizePosteItalianeWording(wording).startsWith('la spedizione è stata presa in carico presso il punto poste')
    ? { status: 'exception', stage: 'exception' }
    : undefined;
}

// The page's label over a movement, which 17TRACK writes before the movement's own sentence. The return's label stays:
// it starts the way back, whatever the sentence after it says.
const LABEL = /^(presa in carico|in transito|in consegna|consegnata), (?=\S)/u;

/**
 * The stage of a movement as 17TRACK copies it, under its milestone: "In transito, la spedizione è in transito". Registered
 * mail gives only the end of a sentence, which the milestone begins ("In consegna, in data"), as in Poste's own answer.
 */
export function posteItalianeRelayedStage(wording: string): Stage | undefined {
  const value = normalizePosteItalianeWording(wording);
  const label = LABEL.exec(value)?.[1];
  const said = label ? value.slice(label.length + 2) : value;
  return classifyPosteItalianeStatus(label && FRAGMENT.test(said) ? `${label} ${said.replace(/\s*\bin data$/u, '')}` : said)?.stage;
}

const KEEPERS = new Map([
  // A change to the delivery instructions: a notice, before or during a round, after a failed one or before any.
  ['cambio disposizioni di consegna',
    'A change to the delivery instructions. It moves nothing: the scan keeps the stage of the one before it.'],
  // SDA's row in Ship24's copy, after a round that found nobody in. Poste's own scan says when the parcel can be collected.
  ['inizio giacenza',
    'The delivering office starts to hold the parcel after a failed round. It moves nothing: the scan keeps the stage of the one before it.'],
]);

// Poste Italiane's notice of slowdowns outside its control, here for parcels from outside the EU: it moves nothing.
const DELAY = /^per circostanze indipendenti dall['’]operatività di poste italiane si stanno registrando rallentamenti\b/u;
const DELAY_NOTE = 'A notice of slowdowns outside Poste Italiane\'s control. It moves nothing: the scan keeps the stage of the one before it.';

/** Whether a scan is a notice that keeps the stage the parcel had. */
export function keepsPosteItalianeStage(wording: unknown): boolean {
  const value = normalizePosteItalianeWording(wording);
  return KEEPERS.has(value) || DELAY.test(value);
}

/**
 * What the map says about one scan: DoveQuando's wording carries no code. A coded row is SENGI Express's leg on its
 * line to Poste (the adapter's `sengi` step), which takes SENGI's map.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => classifyPosteItalianeStatus(wording)?.stage ?? (code ? sengiExpressStatusMap.stage(code, wording) : undefined),
  gaps: [...KEEPERS].map(([wording, note]) => ({ wording, note })),
  gapNote: (_code, wording) => (DELAY.test(normalizePosteItalianeWording(wording)) ? DELAY_NOTE : undefined),
  returnTrip: 'After "in restituzione al mittente" Poste words the movements, the round and the delivery on the way back as those on the way out; the delivery is the sender\'s.',
  // Postal Ninja's English for the same movement, "RETURNED TO SENDER", comes at its minute, before the way back.
  startsReturn: (_code, wording) => posteItalianeStartsReturn(wording) || wording === 'returned to sender',
};
