import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as chronopost } from '../chronopost/status.js';
import { statusMap as dpd } from '../dpd/status.js';

const labels: Record<string, ClassifiedStatus> = {
  'SHIPPING INFO SENT TO BRT': { status: 'pending', stage: 'registered' },
  COLLECTED: { status: 'in_transit', stage: 'accepted' },
  DEPARTED: { status: 'in_transit', stage: 'in_transit' },
  'ARRIVED AT DEPOT': { status: 'in_transit', stage: 'in_transit' },
  'FOR DELIVERY': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'ARRIVED AT BRT LOCKER': { status: 'in_transit', stage: 'ready_for_pickup' },
  'COLLECTED AT BRT LOCKER': { status: 'delivered', stage: 'delivered' },
  'ARRIVED AT BRT-FERMOPOINT': { status: 'in_transit', stage: 'ready_for_pickup' },
  'COLLECTED AT BRT-FERMOPOINT': { status: 'delivered', stage: 'delivered' },
  // The partner abroad that delivers the parcel has left it at its parcel shop.
  'TO COLLECT AT THE PARCEL SHOP': { status: 'in_transit', stage: 'ready_for_pickup' },
  // The partner abroad that delivers the parcel has it for delivery, given at the minute of FOR DELIVERY.
  'TO BE DELIVERED': { status: 'in_transit', stage: 'in_transit' },
  'UNKNOWN/INCOMPLETE CONSIGNEE': { status: 'exception', stage: 'failed_attempt' },
  // The partner abroad that delivers the parcel could not deliver it at the address given. The label is cut short as shown.
  'NON-EXISTENT/INCOMPLETE ADDRES': { status: 'exception', stage: 'failed_attempt' },
  // The courier found no one in and left a notice.
  'NOTICE OF ATTEMPTED DELIVERY': { status: 'exception', stage: 'failed_attempt' },
  // The courier found the recipient's premises closed.
  'CONSIGNEE CLOSED': { status: 'exception', stage: 'failed_attempt' },
  // The courier found the recipient's business gone.
  'CONSIGNEE CLOSED DOWN': { status: 'exception', stage: 'failed_attempt' },
  // The round to a BRT locker that is broken, or has no free compartment: another round or a pickup point follows.
  'LOCKER OUT OF ORDER': { status: 'exception', stage: 'failed_attempt' },
  'LOCKER NO SPACE AVAILABLE': { status: 'exception', stage: 'failed_attempt' },
  // The recipient refused the parcel, which goes back or is offered again.
  'REFUSED: GOODS NOT ORDERED': { status: 'exception', stage: 'exception' },
  'REFUSED FOR NO REASON': { status: 'exception', stage: 'exception' },
  // Some of the shipment's parcels were delivered: the rest is still to come.
  'PARTIAL DELIVERY': { status: 'in_transit', stage: 'in_transit' },
  // Closed on its weekly closing day, which Italian shops call "chiuso per turno".
  'CLOSED FOR SHIFT': { status: 'exception', stage: 'failed_attempt' },
  // After a missed delivery, the parcel sent on to a BRT-fermopoint for its recipient to collect: its round there
  // and its arrival follow.
  'REDIRECT TO BRT-FERMOPOINT': { status: 'in_transit', stage: 'in_transit' },
  // Sent on by another route at the depot, between the shipping information and the departure.
  'RE-ROUTED': { status: 'in_transit', stage: 'in_transit' },
  // A parcel bound abroad sent on from BRT's depot to the partner's network that delivers it, after its departure.
  'FORWARD TO OTHER DEPOT': { status: 'in_transit', stage: 'in_transit' },
  // The partner abroad found no one in on its round; the next round or a return follows.
  'ABSENT AFTER ATTEMPT.DELIVERY': { status: 'exception', stage: 'failed_attempt' },
  // A public demonstration holds the parcel up.
  TURMOIL: { status: 'exception', stage: 'exception' },
  // A strike does too, day after day.
  STRIKE: { status: 'exception', stage: 'exception' },
  // BRT's claim file on a shipment damaged or lost, and the settlement it offers.
  'DAMAGE WARNING': { status: 'exception', stage: 'exception' },
  'TRANS. SETTLEMENT PROPOSAL': { status: 'exception', stage: 'exception' },
  // The patron saint's holiday where the parcel is going holds it for the day, before the delivery depot.
  'PATRONAL HOLIDAY': { status: 'in_transit', stage: 'in_transit' },
  // Bad weather holds the parcel up at a depot, which BRT words in lower case; the next scans move it on.
  'METEOROLOGICAL EVENT': { status: 'in_transit', stage: 'in_transit' },
  // The way back starts: the scans after it carry the shipment back, and its DELIVERED there is the sender's.
  'RETURNED TO SENDER': { status: 'exception', stage: 'exception' },
  DELIVERED: { status: 'delivered', stage: 'delivered' },
};

/**
 * The labels BRT's Italian page gives the scans its English page labels so,
 * as both pages show them. The Italian of a locker's scans has not been seen.
 */
const ITALIAN: Readonly<Record<string, string>> = {
  'DATI SPEDIZ. TRASMESSI A BRT': 'SHIPPING INFO SENT TO BRT',
  RITIRATA: 'COLLECTED',
  PARTITA: 'DEPARTED',
  'ARRIVATA IN FILIALE': 'ARRIVED AT DEPOT',
  'IN CONSEGNA': 'FOR DELIVERY',
  'ARRIVATA AL BRT-FERMOPOINT': 'ARRIVED AT BRT-FERMOPOINT',
  'RITIRATA AL BRT-FERMOPOINT': 'COLLECTED AT BRT-FERMOPOINT',
  'DESTINATAR.SCONOSC./INCOMPLETO': 'UNKNOWN/INCOMPLETE CONSIGNEE',
  'MANIFESTAZIONE PUBBLICA': 'TURMOIL',
  'RESO MITTENTE': 'RETURNED TO SENDER',
  CONSEGNATA: 'DELIVERED',
  'DESTIN.ASSENTE:LASCIATO AVVISO': 'NOTICE OF ATTEMPTED DELIVERY',
  'REINDIRIZZATA A BRT-FERMOPOINT': 'REDIRECT TO BRT-FERMOPOINT',
  // From BRT's own legend of its events, whose English labels the page has shown.
  'RIFIUTA SENZA MOTIVAZIONE': 'REFUSED FOR NO REASON',
  'RIFIUTA:MERCE NON ORDINATA': 'REFUSED: GOODS NOT ORDERED',
  'DESTINATARIO CHIUSO': 'CONSIGNEE CLOSED',
  "CESSATA ATTIVITA' DESTINATARIO": 'CONSIGNEE CLOSED DOWN',
  'INDIRIZ.INESISTENTE/INCOMPLETO': 'NON-EXISTENT/INCOMPLETE ADDRES',
  'ASSENTE DOPO LASCIATO AVVISO': 'ABSENT AFTER ATTEMPT.DELIVERY',
  'LOCKER GUASTO': 'LOCKER OUT OF ORDER',
  'LOCKER PIENO': 'LOCKER NO SPACE AVAILABLE',
  'CHIUSO PER TURNO': 'CLOSED FOR SHIFT',
  'CONSEGNATA PARZIALMENTE': 'PARTIAL DELIVERY',
  'DA RITIRARE AL PARCEL SHOP': 'TO COLLECT AT THE PARCEL SHOP',
  'DA CONSEGNARE': 'TO BE DELIVERED',
  'INOLTRO ALTRA FILIALE': 'FORWARD TO OTHER DEPOT',
  SCIOPERO: 'STRIKE',
  "FESTIVITA' PATRONALE": 'PATRONAL HOLIDAY',
  'EVENTO METEOROLOGICO': 'METEOROLOGICAL EVENT',
  'PREAVVISO DI DANNO': 'DAMAGE WARNING',
  'PROPOSTA LIQUID.NE TRANSATTIVA': 'TRANS. SETTLEMENT PROPOSAL',
  'RESO AL MITTENTE': 'RETURNED TO SENDER',
};

const PROBLEM: ClassifiedStatus = { status: 'exception', stage: 'exception' };
const FAILED: ClassifiedStatus = { status: 'exception', stage: 'failed_attempt' };
const CUSTOMS: ClassifiedStatus = { status: 'in_transit', stage: 'customs' };
const MOVING: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };

/** The other labels of BRT's legend of its events, whose English the page has not shown. */
const LEGEND: Readonly<Record<string, ClassifiedStatus>> = {
  'RIFIUTA:SPEDITA IN RITARDO': PROBLEM,
  "RIFIUTA:MERCE GIA' RICEVUTA": PROBLEM,
  'RIFIUTA:SPEDITA IN ANTICIPO': PROBLEM,
  'RIFIUTA:RESO NON AUTORIZZATO': PROBLEM,
  'RIFIUTO PER COLLO DANNEGGIATO': PROBLEM,
  'RIFIUTA:NON RICEVE C/ASSEGNO': PROBLEM,
  'RIFIUTA:CHIEDE CONTROLLO MERCE': PROBLEM,
  'RIFIUTA:NON PAGA TRASPORTO': PROBLEM,
  'RIFIUTA:NON PAGA DAZI DOGANALI': PROBLEM,
  'RIFIUTA CONSEGNA TASSATIVA': PROBLEM,
  'RIFIUTATA DAL BRT-FERMOPOINT': PROBLEM,
  'RIFIUTATA DAL DESTINATARIO': PROBLEM,
  // Reasons a round did not deliver.
  'RIMANDA LA CONSEGNA': FAILED,
  'CHIESTA CONSEGNA ALTRO INDIR.': FAILED,
  'DESTINATARIO CHIUSO PER FERIE': FAILED,
  "ESERCIZIO NON IN ATTIVITA'": FAILED,
  'PINCODE ERRATO O MANCANTE': FAILED,
  // Held at the depot ("giacenza") until the sender decides, or about to be.
  'IN GIACENZA': PROBLEM,
  'IN ATTESA APERTURA GIACENZA 2G': PROBLEM,
  'IN ATTESA APERTURA GIACENZA 3G': PROBLEM,
  'IN ATTESA APERTURA GIACENZA 5G': PROBLEM,
  'IN ATTESA APERTURA GIACENZA 9G': PROBLEM,
  // Not collected in time.
  'FERMO DEPOSITO:NESSUNO RITIRA': PROBLEM,
  'SCADUTI TERMINI PER IL RITIRO': PROBLEM,
  'NON RITIRATA AL PARCEL SHOP': PROBLEM,
  'COLLO/I MANCANTE/I': PROBLEM,
  'CONTATTARE FILIALE': PROBLEM,
  'DOCUMENTI INCOMPLETI/MANCANTI': PROBLEM,
  'DATI MANCANTI PER LA FATTURA': PROBLEM,
  'NON CONSEGNAB.FORZA MAGGIORE': PROBLEM,
  'DOCUMENTI DOGANALI MANCANTI': CUSTOMS,
  'FERMA PER CONTROLLI DOGANALI': CUSTOMS,
  'DISTRUTTA/REQUISITA DA DOGANA': PROBLEM,
  'SPEDIZIONE IN TRANSITO': MOVING,
  // Roads, power or people hold the parcel up, as a strike does.
  'BLOCCO CIRCOLAZIONE': PROBLEM,
  'BLOCCO STRADALE': PROBLEM,
  'CAUSA FORZA MAGGIORE': PROBLEM,
  'DISAGI DOPO MANIFESTAZIONE': PROBLEM,
  'INTERRUZIONE ENERGIA ELETTRICA': PROBLEM,
  'MANIFESTAZIONE SPORTIVA': PROBLEM,
  'ALLUVIONE/NUBIFRAGIO': PROBLEM,
  TERREMOTO: PROBLEM,
  // Weather, a holiday or a slow day, after which it moves on.
  'ACQUA ALTA': MOVING,
  'MARE MOLTO MOSSO': MOVING,
  'NEVICATA ECCEZIONALE': MOVING,
  'FESTIVITA REGIONALE': MOVING,
  'GIORNATA SEMI-FESTIVA': MOVING,
  'RALLENTAMENTI OPERATIVI': MOVING,
  'RITARDO PER MOTIVI INTERNI': MOVING,
};

const key = (label: string) => label.replace(/\s+/g, ' ').trim().toUpperCase();

/** The English label of a label BRT's Italian page gives, upper-cased; undefined for any other. */
export function brtEnglishLabel(label: string): string | undefined {
  const italian = key(label);
  return Object.hasOwn(ITALIAN, italian) ? ITALIAN[italian] : undefined;
}

/** Whether a label is one BRT's Italian page gives and this map reads. */
export function readsBrtItalian(label: string): boolean {
  return brtEnglishLabel(label) !== undefined || Object.hasOwn(LEGEND, key(label));
}

const CLAIMS: ReadonlySet<string> = new Set(['DAMAGE WARNING', 'TRANS. SETTLEMENT PROPOSAL']);

/** Whether a label belongs to BRT's claim file, which can open weeks after the delivery. */
export function isBrtClaim(label: string): boolean {
  return CLAIMS.has(brtEnglishLabel(label) ?? key(label));
}

/** Whether a label starts the shipment's way back to its sender. */
export function startsBrtReturn(label: string): boolean {
  return (brtEnglishLabel(label) ?? key(label)) === 'RETURNED TO SENDER';
}

/** A label's reading, in English or Italian. */
export function classifyBrtStatus(label: string): ClassifiedStatus | undefined {
  const english = brtEnglishLabel(label) ?? key(label);
  if (Object.hasOwn(labels, english)) return labels[english];
  return Object.hasOwn(LEGEND, english) ? LEGEND[english] : undefined;
}

/** A scan of BRT's as a universal provider relays it under BRT's name, in English or Italian: its own label, read by this map. */
export function brtRelayedScan(label: string): { stage: Stage; wording: string } | undefined {
  const stage = classifyBrtStatus(label)?.stage;
  return stage && { stage, wording: label.trim() };
}

/** In the DPD leg that brought a parcel to BRT, the scans whose stage the scans before them decide (`stagedDpdLeg`). */
export const DPD_INTAKE: ReadonlySet<string> = new Set(['PARCEL_HANDED', 'ORI']);
export const DPD_TRANSIT: ReadonlySet<string> = new Set(['IN_TRANSIT', 'SPL', 'AT_DELIVERY_CENTER']);

const DPD_LEG_TRANSIT = 'In the DPD leg before BRT it moves the parcel once DPD has taken it in, and the adapter reads it in transit then; before that the adapter leaves it without a stage.';

/**
 * What the map says about one scan. BRT's own scans carry no code. A scan with a code comes from
 * the leg of the partner that brought the parcel to BRT and reads that partner's map. In DPD's leg
 * the hand-over and the depot's intake always get a stage, which the scans before them decide.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? chronopost.stage(code, wording) ?? dpd.stage(code, wording) : classifyBrtStatus(wording)?.stage),
  gaps: [
    ...chronopost.gaps,
    ...dpd.gaps.flatMap((gap) => (gap.code === undefined || DPD_INTAKE.has(gap.code) ? []
      : [{ ...gap, note: DPD_TRANSIT.has(gap.code) ? DPD_LEG_TRANSIT : gap.note }])),
  ],
};
