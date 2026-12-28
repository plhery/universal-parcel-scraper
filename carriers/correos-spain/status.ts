/**
 * Correos (Spain) status vocabulary.
 *
 * `codEvento` is the stable key of a localizador event; the
 * `desTextoResumen` next to it is display prose and is never mapped. The
 * vocabulary is explicitly still being observed, so an unmapped code yields no
 * stage at all: the event keeps its raw wording, the result reports `unknown`,
 * and the sync classifies and records it.
 *
 * Provenance: derived from the prior-art client
 * https://github.com/ha-parcel-integrations/ha-correos (MIT) and confirmed
 * against a real ES parcel on 2026-08-24 (admitted → classified →
 * out for delivery → failed attempt → office hold → collected).
 */
import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const EVENT_STATUS: Record<string, ClassifiedStatus> = {
  // Prerregistrado: the sender registered the parcel. Admitido: Correos took it in.
  'A090000V': { status: 'pending', stage: 'registered' },
  'X010000V': { status: 'pending', stage: 'registered' },
  'A010000V': { status: 'in_transit', stage: 'accepted' },
  'A010AA0V': { status: 'in_transit', stage: 'accepted' },
  // A business sender's consignment admitted at a logistics centre ("Remesa admitida en centro logístico"), the first scan.
  'A050010V': { status: 'in_transit', stage: 'accepted' },
  'P040000V': { status: 'in_transit', stage: 'in_transit' },
  'P100000V': { status: 'in_transit', stage: 'in_transit' },
  'P110000V': { status: 'in_transit', stage: 'in_transit' },
  'P101110V': { status: 'in_transit', stage: 'in_transit' },
  'P101120V': { status: 'in_transit', stage: 'in_transit' },
  'P090000V': { status: 'in_transit', stage: 'in_transit' },
  // "Reencaminado": sent on to another office, a minute after the admission.
  'Q020180V': { status: 'in_transit', stage: 'in_transit' },
  // "Sin hueco en Citypaq": at the delivery unit, before any round, the recipient's Citypaq locker had no free
  // compartment; "Reencaminado" minutes after the second such scan sends the parcel on to an office to wait there.
  'O031250R': { status: 'in_transit', stage: 'in_transit' },
  'H010920V': { status: 'in_transit', stage: 'in_transit' },
  // An arrival at a processing centre, here days after customs on a parcel from abroad.
  'P260000V': { status: 'in_transit', stage: 'in_transit' },
  // "Envío no informado": an item from abroad that came without the sending post's electronic data, then processed on.
  'Z130000R': { status: 'in_transit', stage: 'in_transit' },
  'G01L010V': { status: 'in_transit', stage: 'in_transit' },
  'H01I360V': { status: 'in_transit', stage: 'in_transit' },
  'X020000V': { status: 'in_transit', stage: 'in_transit' },
  'X040000V': { status: 'in_transit', stage: 'in_transit' },
  'X060000V': { status: 'in_transit', stage: 'in_transit' },
  'X070000V': { status: 'in_transit', stage: 'in_transit' },
  'X110100V': { status: 'in_transit', stage: 'in_transit' },
  'H020000V': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'X080000V': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // "En proceso de entrega" from the delivery unit, minutes before the delivery.
  'G01D360V': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'H01I350V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // Worded like H01I350V ("At recipient's disposal"): after an attempt that found the addressee absent, the item waits
  // at the office for collection.
  'H01I330V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // "Awaiting collection by the recipient in a CityPaq device": the round left it in the locker.
  'H260800V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // H01 relays the UPU's unsuccessful-delivery event: C is the measure that holds the item
  // while its addressee is notified, 12 the addressee being absent. Correos words it "In
  // delivery", but the item waits at the delivery office for collection.
  'H01C120V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'X380000V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'X390000V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // Community-integration reconstructions, not yet re-observed: kept, but an
  // unmapped code elsewhere still reports unknown rather than guessing.
  'L010000V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'I01H210V': { status: 'delivered', stage: 'delivered' },
  'X120000V': { status: 'delivered', stage: 'delivered' },
  'I010000V': { status: 'delivered', stage: 'delivered' },
  // Worded "Entregado", like the other delivery codes.
  'I01E030V': { status: 'delivered', stage: 'delivered' },
  // The same delivery under another I01 code, after the sort at the delivering office.
  'I011020V': { status: 'delivered', stage: 'delivered' },
  // Collected by its addressee at a CityPaq locker.
  'I010400V': { status: 'delivered', stage: 'delivered' },
  'H010930R': { status: 'exception', stage: 'failed_attempt' },
  // The recipient absent on the round, the item to be collected at the post office.
  'H010940V': { status: 'exception', stage: 'failed_attempt' },
  'H06P010V': { status: 'exception', stage: 'failed_attempt' },
  // "En proceso de entrega": the delivering office prepares the item in the morning, before it takes it in and hours
  // before its round ("En reparto").
  'H06P050V': { status: 'in_transit', stage: 'in_transit' },
  'X090100R': { status: 'exception', stage: 'failed_attempt' },
  'X090060R': { status: 'exception', stage: 'failed_attempt' },
  'X130000R': { status: 'exception', stage: 'failed_attempt' },
  // "Envío a estacionar": after the round, held for an incorrect address until the sender says what to do.
  'M01E020R': { status: 'exception', stage: 'failed_attempt' },
  // "Estacionado": held at the delivery unit, waiting for the sender's instructions.
  'M01E320R': { status: 'exception', stage: 'exception' },
  'EOL.9001': { status: 'exception', stage: 'failed_attempt' },
  // "Archived": Correos stores the parcel after it could not give it back to its sender either.
  'L040000R': { status: 'exception', stage: 'exception' },
  // Sent back at the sender's or the recipient's request.
  'O140000V': { status: 'exception', stage: 'exception' },
  // Observed live on public parcels in the number corpus.
  'B030000V': { status: 'in_transit', stage: 'in_transit' },
  'C230000V': { status: 'in_transit', stage: 'in_transit' },
  'C010000V': { status: 'in_transit', stage: 'in_transit' },
  'D050000V': { status: 'in_transit', stage: 'in_transit' },
  'F010000V': { status: 'in_transit', stage: 'in_transit' },
  'G200000V': { status: 'in_transit', stage: 'in_transit' },
  'H250000V': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'ADV0000V': { status: 'in_transit', stage: 'accepted' },
  'H01R390V': { status: 'exception', stage: 'failed_attempt' },
  'H01R420V': { status: 'exception', stage: 'failed_attempt' },
  // The same relayed event: not delivered for reasons outside the post's control, to be tried again the next working day.
  'H01B240V': { status: 'exception', stage: 'failed_attempt' },
  // The same relayed event and measure (B, another round), with C's reason above: the addressee absent.
  'H01B120V': { status: 'exception', stage: 'failed_attempt' },
  // Recorded straight after the parcel went out for delivery.
  'H01R424V': { status: 'exception', stage: 'failed_attempt' },
  // Held at the office for the recipient to collect: observed live.
  'G01L020V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The same wording for a pickup point (PUDO) the round left the parcel at.
  'GPUDO01V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The same wording again, under H07.
  'H070000V': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The pickup window closed: the parcel goes back to the sender.
  'L03D320R': { status: 'exception', stage: 'exception' },
  // The sender left the parcel in a Citypaq locker: it is with Correos, whose office admits it later.
  'A170000V': { status: 'in_transit', stage: 'accepted' },
  // The sender left the parcel at a drop-off point (PUDO); Correos admits it later.
  'ZPUDO00V': { status: 'in_transit', stage: 'accepted' },
  // Collected from the address a pickup request gave, before admission.
  'HI10002V': { status: 'in_transit', stage: 'accepted' },
  // Observed live on public certified letters in the number corpus.
  'E000001V': { status: 'in_transit', stage: 'customs' },
  'E040990V': { status: 'in_transit', stage: 'customs' },
  // Arrived at customs, days after leaving the exchange office.
  'E05F000V': { status: 'in_transit', stage: 'customs' },
  // In the origin country's customs, its processing under way minutes later; then the processing completed, which
  // puts the parcel back in transit.
  'B170000V': { status: 'in_transit', stage: 'customs' },
  'B220000V': { status: 'in_transit', stage: 'customs' },
  'B180000V': { status: 'in_transit', stage: 'in_transit' },
  'E510000V': { status: 'in_transit', stage: 'in_transit' },
  'E500000V': { status: 'in_transit', stage: 'customs' },
  // A further round after the charges: in processing, then completed, once or twice a minute apart,
  // which puts the parcel back in transit.
  'E040000V': { status: 'in_transit', stage: 'customs' },
  'E050000V': { status: 'in_transit', stage: 'in_transit' },
  'E020000V': { status: 'in_transit', stage: 'in_transit' },
  // An import under customs transit: procedures started, transit authorised, transit cleared, in
  // processing at the same minute, all in customs; then the procedures finished, which puts the
  // parcel back in transit.
  'E819300V': { status: 'in_transit', stage: 'customs' },
  'E508700V': { status: 'in_transit', stage: 'customs' },
  'E134630V': { status: 'in_transit', stage: 'customs' },
  'E314004V': { status: 'in_transit', stage: 'customs' },
  // Inspected ("Envío inspeccionado"), recorded at the minute its processing completed with charges.
  'E771180R': { status: 'in_transit', stage: 'customs' },
  // In customs processing, days after an import's customs transit cleared.
  'E01E500R': { status: 'in_transit', stage: 'customs' },
  // In customs processing awaiting documents ("pendiente de documentación"), seconds after it started: still held there.
  'OE40000R': { status: 'in_transit', stage: 'customs' },
  'E190000V': { status: 'in_transit', stage: 'in_transit' },
  // Handed back to the sender, never a delivery to the recipient; then the reasons that start the way back.
  'I020000V': { status: 'exception', stage: 'returned' },
  'I01H230V': { status: 'exception', stage: 'returned' },
  'O130000V': { status: 'exception', stage: 'exception' },
  'L031070R': { status: 'exception', stage: 'exception' },
  'L03D240R': { status: 'exception', stage: 'exception' },
  // The import cancelled ("Importación cancelada") after customs cleared it: the parcel goes back, sorted and out
  // through the exchange office the next days, as a parcel from the United States did before USPS scanned it again.
  'E150000R': { status: 'exception', stage: 'exception' },
  // "Dirección incorrecta": sent back for an incorrect address, and the hold lifted at the same minute for that
  // return ("Desestacionado", which Correos explains as awaiting return).
  'L03D100R': { status: 'exception', stage: 'exception' },
  'M02E360V': { status: 'exception', stage: 'exception' },
};

// Codes the English reply leaves without a summary, worded from the Spanish one.
const ENGLISH_SUMMARY: Readonly<Record<string, string>> = {
  'HI10002V': 'Shipment collected',
};

/** The English summary of a code the localizador gives none in English. */
export function correosSpainEnglishSummary(code: string): string {
  return ENGLISH_SUMMARY[code] ?? '';
}

/** The codes that send the parcel back: the scans after them are the return's. */
const RETURN_STARTS: ReadonlySet<string> = new Set([
  'O140000V', 'L03D320R', 'O130000V', 'L031070R',
  'L03D240R', 'E150000R', 'L03D100R', 'M02E360V',
]);

/** Whether a code sends the parcel back to its sender. */
export function startsCorreosSpainReturn(code: string): boolean {
  return RETURN_STARTS.has(code);
}

/**
 * The stage and status for a Correos `codEvento`, or undefined when unmapped. `returning` says a scan before it sent
 * the parcel back, so its movements are the return's.
 */
export function classifyCorreosSpainStatus(code: string, returning = false): ClassifiedStatus | undefined {
  const mapped = EVENT_STATUS[code];
  if (!mapped || !returning) return mapped;
  const stage = returnLegStage(mapped.stage);
  return stage === mapped.stage ? mapped : { status: languageStageStatus(stage), stage };
}

/**
 * The scans the review queue holds without their code, from before events
 * kept it, by `normalizeStatusWording` wording. Each is the summary Correos
 * gives that code.
 */
const UNCODED_SCANS: ReadonlyMap<string, string> = new Map([
  ['a disposición del destinatario', 'G01L020V'],
]);

/** What the map says about one scan, by its `codEvento`. A row whose only text is its placeholder-like code is no scan. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const key = code ? code.toLocaleUpperCase('en-US') : UNCODED_SCANS.get(wording);
    return key ? classifyCorreosSpainStatus(key)?.stage : undefined;
  },
  gaps: [
    { code: 'M01E330V', note: 'The sender\'s instructions for a held parcel received ("Recibidas instrucciones"): no movement, so the '
      + 'parcel keeps the stage of the hold before it until the scan that lifts it.' },
    { code: 'R010752V', note: 'The delivery changed at the request of the sender or the addressee, to another address ("Delivery modified"): an '
      + 'instruction between two scans, so the parcel keeps the stage of the one before it.' },
    { code: 'A1234568', note: 'A row whose only text is its placeholder-like code, written beside the scans of an item from abroad and '
      + 'again before its round: no scan wording and no step, so the parcel keeps the stage of the scan before it.' },
  ],
};
