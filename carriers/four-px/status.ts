import { classifyWording, languageStageStatus, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import { DPD_DE_DAY_ANNOUNCEMENT } from '../dpd-de/status.js';

const CODES = new Map<string, ClassifiedStatus>([
  ['FPX_S_OK', { status: 'delivered', stage: 'delivered' }],
  ['FPX_D_SD', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A partner's driver left the parcel at a pickup shop, or the shop took it over.
  ['FPX_D_SASPS', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['FPX_D_FD', { status: 'exception', stage: 'failed_attempt' }],
  ['FPX_D_DDRH', { status: 'exception', stage: 'failed_attempt' }], // The recipient was not in; a notice was left.
  // The partner could not deliver to the address given and is checking it, before 4PX's "Delivery failed".
  ['FPX_D_FDIA', { status: 'exception', stage: 'failed_attempt' }],
  ['FPX_D_BH', { status: 'exception', stage: 'failed_attempt' }], // Outside the recipient's business hours.
  // The partner's decision to send the parcel back for that address: the return is under way, not yet with the sender.
  ['FPX_M_PRTS', { status: 'exception', stage: 'exception' }],
  // The returned parcel is back at 4PX in the country it left.
  ['FPX_O_RTOC', { status: 'exception', stage: 'returned' }],
  // 4PX handing the parcel back to its client, the sender, at the origin after the pickup: it does not go abroad.
  ['FPX_C_BTC', { status: 'exception', stage: 'returned' }],
  ['FPX_L_RPIF', { status: 'pending', stage: 'registered' }],
  // 4PX's operation point packing an order from its warehouse for the carrier that collects it next, minutes before
  // that carrier's pickup: the parcel is not on its way yet, as the shared rule reads ParcelsApp's copy.
  ['FPX_C_RDFF', { status: 'pending', stage: 'registered' }],
  ['FPX_L_SC', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_SPLS', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_SPQS', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_AAF', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_C_ADFF', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_F_ST', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_PT', { status: 'in_transit', stage: 'in_transit' }], // Left the origin facility, awaiting the line haul.
  ['FPX_M_HA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_DFOA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_ATA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_CRSD', { status: 'in_transit', stage: 'customs' }],
  ['FPX_I_CP', { status: 'in_transit', stage: 'customs' }],
  // The import clearance waits on the recipient's details, a minute after it started: still with customs.
  ['FPX_I_CC', { status: 'in_transit', stage: 'customs' }],
  ['FPX_I_RCUK', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_D_AOPC', { status: 'in_transit', stage: 'in_transit' }],
  // The destination post's processing centre, in the minute that post scans the parcel's arrival in the country.
  ['FPX_D_APC', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_D_STPP', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_D_HQ', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_D_DFD', { status: 'in_transit', stage: 'in_transit' }], // Left the destination's national sorting centre.
  // Handed to the delivering partner's warehouse, waiting for its first scan there.
  ['FPX_D_AAD', { status: 'in_transit', stage: 'in_transit' }],
  // The delivering partner's facility in the destination, the minute that partner picked the parcel up.
  ['FPX_D_TRAA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_O_RR', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_IT', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_O_DW', { status: 'in_transit', stage: 'in_transit' }], // Left the origin sorting centre.
  ['FPX_O_RC', { status: 'in_transit', stage: 'in_transit' }], // At the hub the line haul leaves from.
  ['FPX_O_NM', { status: 'in_transit', stage: 'in_transit' }], // At the origin facility, waiting for the line haul's pickup.
  ['FPX_Q_ECC', { status: 'in_transit', stage: 'in_transit' }], // Export clearance complete; the parcel moves on.
  // The airline refused the parcel because its weight differed from the declared one: it stays at the origin
  // facility to be measured again, a problem to resolve rather than a step on the way.
  ['FPX_C_WD', { status: 'exception', stage: 'exception' }],
  // The airline refused the parcel for its category, such as a liquid: it goes back to the origin facility to be sent again.
  ['FPX_C_CRLD', { status: 'exception', stage: 'exception' }],
  // A powder found in the parcel at the origin warehouse: held there, as a restricted category.
  ['FPX_C_CRPW', { status: 'exception', stage: 'exception' }],
]);
// A partner's step filed under a code that says otherwise, or under a code no source documents, by code and
// `normalizeStatusWording` wording: a partner can word a move between its sorting centre and the office that
// delivers as "In transit" under 4PX's delivery code, days before the round. Sagawa's round in Japan, "配達中"
// from the branch that delivers, comes under FPX_D_FAD, and so does a Swedish partner's round in English. DHL's
// record of the parcel on its way to DHL, relayed without a code beside it, also comes under FPX_O_MSCAN.
const RESTAGED: ReadonlyMap<string, Stage> = new Map([['FPX_D_SD\u0000in transit', 'in_transit'],
  ['FPX_D_FAD\u0000配達中', 'out_for_delivery'], ['FPX_D_FAD\u0000your parcel is out for delivery', 'out_for_delivery'],
  ['FPX_O_MSCAN\u0000the shipment is in transit to dhl', 'in_transit']]);
// Colissimo's record of the label for the last mile in France, copied hours before 4PX's pickup: the parcel is still
// with the sender. 4PX writes the ô as "?". It comes without a code, or under a code that relays a partner's step.
const COLISSIMO_LABEL = ['votre colissimo va bientôt nous être confié ! il est en cours de préparation chez votre expéditeur.',
  'votre colissimo va bient?t nous être confié ! il est en cours de préparation chez votre expéditeur.'];
// These codes relay whatever step a partner reported, from a label to an
// arrival in the destination country, so the wording decides the stage.
const WORDED = new Set(['FPX_O_IR', 'FPX_O_IRI']);
// By `normalizeStatusWording` wording. A partner's label can name its own
// waybill: "Waybill generated for …", as Emile words it, and its order data
// the partner it went to: "Order information has been transmitted to DPD."
// Asendia Hong Kong, which flies parcels for 4PX, relays its label, then the
// manifest it makes once the parcel has left 4PX's facility. Helthjem's notice that
// the shop announced the parcel is relayed as "Parcel arrival notified". A line haul's
// "Shipment info received" and a US partner's "Label created" can follow the measuring;
// the shared result reads such a late registration as transit. iMile's order data in
// Italy is "Order submited.", as iMile's own map reads it, and a partner's number given to the
// order "Tracking number allocated & order ready", in the minute of 4PX's pickup. A partner's order, as its first row,
// can read "Shipping order created.". Colissimo's record of its label for the last mile in France comes under these codes too.
const WORDING: ReadonlyMap<string, Stage> = new Map([...COLISSIMO_LABEL.map((wording) => [wording, 'registered'] as const),
  ['waybill generated', 'registered'], ['order data transmitted', 'registered'],
  ['label creation', 'registered'], ['label created', 'registered'], ['shipping label created', 'registered'], ['manifest created', 'in_transit'], ['parcel arrival notified', 'registered'],
  ['shipment info received', 'registered'], ['order submited.', 'registered'], ['tracking number allocated & order ready', 'registered'],
  ['shipping order created.', 'registered'], ['shipment information received', 'registered']]);
// A partner's notices relayed under those codes that move nothing: the scan before keeps its stage.
const RELAYED_NOTICES: ReadonlyMap<string, string> = new Map([
  ['expected delivery date updated', "A partner's revised delivery date, in Canada Post's words: the parcel does not move and keeps the stage of the scan before it."],
]);
// DPD Germany's delivery day relayed without a code, its estimate or the day it moved the delivery to.
const DPD_DAY_NOTE = "DPD's delivery day relayed without a code, its estimate or the day it moved the delivery to: not a scan, so the parcel keeps the stage of the scan before it.";
// A partner's rows that move nothing, by code (none without one) and `normalizeStatusWording` wording.
const NOTICES: readonly IntentionalStatusGap[] = [
  { code: 'FPX_I_DRR', wording: 'customs data processed– shipment on route to destination country',
    note: "NZ Post's customs data processed for the import, before the release: administrative, so the parcel keeps the stage of the scan before it." },
  // Correios's rows on a parcel to Brazil, relayed while the parcel is still at 4PX's facility in China.
  { code: 'FPX_I_DR', wording: 'informações enviadas para análise da autoridade aduaneira/órgãos anuentes',
    note: "Correios's declaration sent to Brazil's customs ahead of the import, relayed before the flight: data, not a customs hold, so the parcel keeps the stage of the scan before it, as Correios's own adapter reads it before the item reaches Brazil." },
  { code: 'FPX_O_OUT', wording: 'objeto postado',
    note: "Correios's record of the posting abroad, relayed after 4PX's facility sent the parcel on: no new acceptance, so the parcel keeps the stage of the scan before it." },
  { wording: 'necessita traducao',
    note: "A partner's placeholder for a row it has not translated, beside the row it stands for: it names no step, so the parcel keeps the stage of the scan before it." },
  { wording: 'common pracel status',
    note: "A partner's placeholder relayed without a code, which names no step: the parcel keeps the stage of the scan before it." },  { wording: 'we are exchanging data internally',
    note: "A Swedish partner's notice relayed without a code that it is passing the parcel's data between its systems: the parcel keeps the stage of the scan before it." },
];
const LABEL_FOR = /^waybill generated for [a-z0-9]+$|^order information has been transmitted to [a-z][a-z .-]{0,30}$/;
// Scans a partner relays without a code, by `normalizeStatusWording` wording.
// A partner's order made before it has the parcel is a label, not a receipt.
const UNCODED: ReadonlyMap<string, Stage> = new Map([
  ['order creation, order submitted, pending to receive.', 'registered'],
  ['your shipment has departed from the transit origin', 'in_transit'],
  ['your shipment has arrived at the transit destination', 'in_transit'],
  ['shipment info received', 'registered'],
  // The shipment's electronic data received, in Chinese: the same notice.
  ['货物电子信息已经收到', 'registered'],
  ...COLISSIMO_LABEL.map((wording) => [wording, 'registered'] as const),
  // Export clearance started, a routine step before the flight and 4PX's coded release ("Export customs clearance
  // complete"): the parcel goes on its way, held by no customs.
  ['export customs clearance started', 'in_transit'],
  // The hand-over to iMile's regional centre for the last mile, not a delivery to the recipient.
  ['shipment delivered to imile rdc or lastmile vendor', 'in_transit'],
  // SpeedX's scan on its way to the delivering facility, at the same second as SpeedX's own.
  ['in transit to destination facility', 'in_transit'],
  // GOFO's arrival at its sorting centre and departure from its regional hub, relayed beside GOFO's coded copies
  // (612, 411) of the same scans.
  ['arrived at sorting center', 'in_transit'],
  ['departed gofo regional hub', 'in_transit'],
  // DHL's record of the sender's data for the last leg and of the parcel on its way to DHL, as DHL's own map reads them.
  ['the instruction data for this shipment have been provided by the sender to dhl electronically.', 'registered'],
  ['the instruction data for this shipment have been provided by the sender to dhl electronically', 'registered'],
  ['the shipment is in transit to dhl', 'in_transit'],
  // After the landing: the parcels collected from the airline's terminal, then handed to the delivering partner's
  // warehouse (FPX_D_AAD).
  ['packages have been picked up （包裹已陆续提取）', 'in_transit'],
  // NZ Post's depot sending a parcel it held out again, its event code ("Redel") leading the sentence.
  ['redel item has been sent for redelivery', 'in_transit'],
  // The destination's customs release, relayed without a code beside the delivering post's own copy ("Item was
  // released by Customs"): the parcel goes on.
  ['cleared customs', 'in_transit'],
  // The parcel readied for the delivering post, between the clearance warehouse's arrival (FPX_D_AOPC) and the way
  // to that post (FPX_D_STPP).
  ['ready for transit to last mile operator', 'in_transit'],
  // A Swedish partner's parcel at its facility, then at the depot its round leaves from (FPX_D_FAD).
  ['your parcel is on our premises', 'in_transit'],
  ['your parcel arrived at our delivery depot', 'in_transit'],
]);

// A partner's systems holding the shipment's data before the parcel reaches it, relayed without a code:
// "Shipment received in … systems (not arrive in …)". A pre-advice before the pickup; when 4PX hands the
// parcel on and the next partner's systems get it, the shared result reads that late registration as transit.
const PRE_ADVICE = /^shipment received in \S+ systems \(not arrive in [^)]+\)$/;
const uncodedStage = (wording: string): Stage | undefined => UNCODED.get(wording) ?? (PRE_ADVICE.test(wording) ? 'registered' : undefined);

export interface FourPxStatus extends ClassifiedStatus {
  source: string;
}

export function fourPxStatus(code: string, description = ''): FourPxStatus | undefined {
  const restaged = RESTAGED.get(`${code}\u0000${normalizeStatusWording(description)}`);
  if (restaged) return { status: languageStageStatus(restaged), stage: restaged, source: 'carrier_map' };
  const mapped = CODES.get(code);
  if (mapped) return { ...mapped, source: 'carrier_map' };
  const uncoded = code ? undefined : uncodedStage(normalizeStatusWording(description));
  if (uncoded) return { status: languageStageStatus(uncoded), stage: uncoded, source: 'carrier_map' };
  if (!WORDED.has(code)) return undefined;
  const exact = wordedStage(normalizeStatusWording(description));
  if (exact) return { status: languageStageStatus(exact), stage: exact, source: 'carrier_map' };
  const worded = classifyWording(description, 'pending');
  return worded.source === 'none' ? undefined : { status: languageStageStatus(worded.stage), stage: worded.stage, source: worded.source };
}

function wordedStage(wording: string): Stage | undefined {
  return WORDING.get(wording) ?? (LABEL_FOR.test(wording) ? 'registered' : undefined);
}

/**
 * What the map says about one scan: a code it maps, the known wording of a
 * code that relays a partner's step, or a codeless scan it knows. Other
 * wording under those codes is left to the shared rules.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (!code) return uncodedStage(wording);
    return RESTAGED.get(`${code}\u0000${wording}`) ?? CODES.get(code)?.stage ?? (WORDED.has(code) ? wordedStage(wording) : undefined);
  },
  gaps: NOTICES,
  gapNote: (code, wording) => {
    if (!code) return DPD_DE_DAY_ANNOUNCEMENT.test(wording) ? DPD_DAY_NOTE : undefined;
    return WORDED.has(code) ? RELAYED_NOTICES.get(wording) : undefined;
  },
};
