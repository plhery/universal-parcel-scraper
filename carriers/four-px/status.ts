import { classifyWording, languageStageStatus, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import { chinaPostRelayedStage } from '../china-post/status.js';
import { DPD_DE_DAY_ANNOUNCEMENT } from '../dpd-de/status.js';

const CODES = new Map<string, ClassifiedStatus>([
  ['FPX_S_OK', { status: 'delivered', stage: 'delivered' }],
  ['FPX_S_OKSC', { status: 'delivered', stage: 'delivered' }], // Against a signature.
  ['FPX_S_OKCC', { status: 'delivered', stage: 'delivered' }], // The recipient took it.
  ['FPX_D_SD', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Yunda's courier setting out with the parcel, on 4PX's line into China.
  ['FPX_D_OFD', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A partner's driver left the parcel at a pickup shop, or the shop took it over.
  ['FPX_D_SASPS', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['FPX_D_FD', { status: 'exception', stage: 'failed_attempt' }],
  ['FPX_D_DDRH', { status: 'exception', stage: 'failed_attempt' }], // The recipient was not in; a notice was left.
  // The partner could not deliver to the address given and is checking it, before 4PX's "Delivery failed".
  ['FPX_D_FDIA', { status: 'exception', stage: 'failed_attempt' }],
  ['FPX_D_DDIA', { status: 'exception', stage: 'failed_attempt' }], // The address is unknown or incorrect.
  ['FPX_D_BH', { status: 'exception', stage: 'failed_attempt' }], // Outside the recipient's business hours.
  // The partner's delivery failed, the recipient unavailable, after its round started: the parcel goes on the next day.
  ['FPX_D_FDNC', { status: 'exception', stage: 'failed_attempt' }],
  ['FPX_D_FDNR', { status: 'exception', stage: 'failed_attempt' }], // The round found the business closed.
  ['FPX_D_FDWP', { status: 'exception', stage: 'failed_attempt' }], // DHL's failed round in Germany, whose parcel then goes to a Packstation.
  // The partner's decision to send the parcel back for that address: the return is under way, not yet with the sender.
  ['FPX_M_PRTS', { status: 'exception', stage: 'exception' }],
  // The returned parcel is back at 4PX in the country it left.
  ['FPX_O_RTOC', { status: 'exception', stage: 'returned' }],
  // 4PX handing the parcel back to its client, the sender, at the origin after the pickup: it does not go abroad.
  ['FPX_C_BTC', { status: 'exception', stage: 'returned' }],
  // The courier that then carries it to the client, under the codes of the return: its pickup, and its delivery to the sender.
  ['FPX_R_LP', { status: 'exception', stage: 'exception' }],
  ['FPX_R_RPD', { status: 'exception', stage: 'returned' }],
  ['FPX_L_RPIF', { status: 'pending', stage: 'registered' }],
  // 4PX's operation point packing an order from its warehouse for the carrier that collects it next, minutes before
  // that carrier's pickup: the parcel is not on its way yet, as the shared rule reads a provider's copy.
  ['FPX_C_RDFF', { status: 'pending', stage: 'registered' }],
  // The same operation point picking the order for that packing.
  ['FPX_C_PP', { status: 'pending', stage: 'registered' }],
  // The line into China: its Hong Kong warehouse takes the parcel in and checks it, the road haul to the Chinese port
  // collects it, leaves and arrives, and customs releases it to the courier that delivers it.
  ['FPX_F_AF', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_INS', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_GXLS', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_LD', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_LA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_I_CPC', { status: 'in_transit', stage: 'in_transit' }],
  // China Post's arrivals at its centres and departures from them, relayed on that line.
  ['FPX_L_GNZZ', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_L_003', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_SDFA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_L_SC', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_SPLS', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_SPQS', { status: 'in_transit', stage: 'accepted' }],
  ['FPX_C_AAF', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_C_ADFF', { status: 'in_transit', stage: 'in_transit' }],
  // "No channel available": the origin facility, having measured the parcel, has no line to send it on yet; it measures
  // it again and sends it on hours later. The parcel waits at the facility, on its way.
  ['FPX_C_HHSB', { status: 'in_transit', stage: 'in_transit' }],
  // The same wait under another code, and the origin warehouse's check of a parcel with a battery.
  ['FPX_C_NC', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_C_NZDC', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_F_ST', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_PT', { status: 'in_transit', stage: 'in_transit' }], // Left the origin facility, awaiting the line haul.
  ['FPX_M_HA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_DFOA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_ATA', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_CRSD', { status: 'in_transit', stage: 'customs' }],
  ['FPX_I_CP', { status: 'in_transit', stage: 'customs' }],
  // The airport's customs house releasing the cargo to the clearance agent, an hour before the agent takes the parcel
  // in (FPX_M_CRSD) and a day before the import clearance succeeds (FPX_I_RCUK): still in customs.
  ['FPX_I_PTCW', { status: 'in_transit', stage: 'customs' }],
  // The parcel at the customs' bonded warehouse, where the import clearance looks at it.
  ['FPX_I_PTCO', { status: 'in_transit', stage: 'customs' }],
  // The import clearance waits on the recipient's details, a minute after it started: still with customs.
  ['FPX_I_CC', { status: 'in_transit', stage: 'customs' }],
  ['FPX_I_RCUK', { status: 'in_transit', stage: 'in_transit' }],
  // The import clearance and the cargo's handling closed, after the release from customs: the parcel moves on.
  ['FPX_I_CCHC', { status: 'in_transit', stage: 'in_transit' }],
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
  // GOFO's facility having the parcel back after a round that did not deliver it, for another try, as GOFO's code 209.
  ['FPX_D_HWTJ', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_M_IT', { status: 'in_transit', stage: 'in_transit' }],
  // Colissimo's platforms in France, the evening before the delivery.
  ['FPX_M_TD', { status: 'in_transit', stage: 'in_transit' }],
  ['FPX_O_DW', { status: 'in_transit', stage: 'in_transit' }], // Left the origin sorting centre.
  ['FPX_O_RC', { status: 'in_transit', stage: 'in_transit' }], // At the hub the line haul leaves from.
  ['FPX_O_NM', { status: 'in_transit', stage: 'in_transit' }], // At the origin facility, waiting for the line haul's pickup.
  ['FPX_Q_UEPC', { status: 'in_transit', stage: 'customs' }], // China Post presenting the item to export customs.
  ['FPX_Q_AAEC', { status: 'in_transit', stage: 'customs' }], // The same step, worded in English.
  ['FPX_Q_ECC', { status: 'in_transit', stage: 'in_transit' }], // Export clearance complete; the parcel moves on.
  // The airline refused the parcel because its weight differed from the declared one: it stays at the origin
  // facility to be measured again, a problem to resolve rather than a step on the way.
  ['FPX_C_WD', { status: 'exception', stage: 'exception' }],
  // The airline refused the parcel for its category, such as a liquid: it goes back to the origin facility to be sent again.
  ['FPX_C_CRLD', { status: 'exception', stage: 'exception' }],
  // The same refusal for a magnetic item.
  ['FPX_C_CRM', { status: 'exception', stage: 'exception' }],
  // A powder found in the parcel at the origin warehouse: held there, as a restricted category.
  ['FPX_C_CRPW', { status: 'exception', stage: 'exception' }],
]);
// The same sentence comes with its closing full stop or without it, as a partner's row is copied: an entry for either reads both.
const listed = (rows: ReadonlyMap<string, Stage>, wording: string): Stage | undefined =>
  rows.get(wording) ?? rows.get(wording.endsWith('.') ? wording.slice(0, -1) : `${wording}.`);

// A partner's step filed under a code that says otherwise, or under a code no source documents, by code and
// `normalizeStatusWording` wording: a partner can word a move between its sorting centre and the office that
// delivers as "In transit" under 4PX's delivery code, days before the round. Sagawa's round in Japan, "配達中"
// from the branch that delivers, comes under FPX_D_FAD, and so does a Swedish partner's round in English. DHL's
// record of the parcel on its way to DHL, relayed without a code beside it, also comes under FPX_O_MSCAN and FPX_O_TD.
// NZ Post's depot holding a parcel until the recipient gets in touch, its event code ("Hldfr8") leading the sentence
// (results leave it out), comes under FPX_M_IT: a problem the recipient has to act on, as the delivering partner's own
// copy reads it.
// GLS Spain's agency that delivers comes under 4PX's delivery code the evening before its round, and the round itself
// under FPX_D_FAD. Evri's gateway and its pickup from the line's partner come under FPX_O_IRD and FPX_O_IRO, after 4PX
// carried the parcel: hand-overs, not its acceptance. CTT's parcel waiting at its operations centre comes under 4PX's
// failed delivery at the instant it arrives there, before any round. Ecoscooting's courier leaving the parcel at the pickup point
// (PUDO_DELIVERY) comes under the shop's code before the shop checks it in, and tells the recipient to wait for that.
// Matkahuolto's parcel waiting at its terminal for the van to the pickup point comes under 4PX's delivery code the day
// before the round, that van under a code no source documents, and the point taking the parcel in under a depot's scan.
const RESTAGED: ReadonlyMap<string, Stage> = new Map([['FPX_D_SD\u0000in transit', 'in_transit'],
  ['FPX_D_FAD\u0000配達中', 'out_for_delivery'], ['FPX_D_FAD\u0000your parcel is out for delivery', 'out_for_delivery'],
  ['FPX_O_MSCAN\u0000the shipment is in transit to dhl', 'in_transit'], ['FPX_O_TD\u0000the shipment is in transit to dhl', 'in_transit'],
  ['FPX_D_SD\u0000en plataforma de destino', 'in_transit'], ['FPX_D_FD\u0000item held at operations centre.', 'in_transit'], ['FPX_D_FAD\u0000en reparto', 'out_for_delivery'],
  ['FPX_O_IRD\u0000accepted by evri gateway', 'in_transit'], ['FPX_O_IRO\u0000collected by evri', 'in_transit'],
  ['FPX_M_IT\u0000hldfr8 item has been held in the depot. please contact your local branch', 'exception'],
  ['FPX_M_IT\u0000item has been held in the depot. please contact your local branch', 'exception'],
  ['FPX_D_OFD\u0000waiting to be loaded for parcel point', 'in_transit'], ['FPX_D_DIP\u0000loaded for delivery to parcel point', 'out_for_delivery'],
  ['FPX_O_RR\u0000received at parcel point', 'ready_for_pickup'],
  ['FPX_D_SASPS\u0000your package has been processed by the courier. we will notify you when it is ready for pickup at the point.', 'out_for_delivery']]);
// Colissimo's record of the label for the last mile in France, copied hours before 4PX's pickup: the parcel is still
// with the sender. 4PX writes the ô as "?". It comes without a code, or under a code that relays a partner's step.
const COLISSIMO_LABEL = ['votre colissimo va bientôt nous être confié ! il est en cours de préparation chez votre expéditeur.',
  'votre colissimo va bient?t nous être confié ! il est en cours de préparation chez votre expéditeur.'];
// The order's data received, on the line into China, with its Hong Kong warehouse first or without: the parcel is not
// there yet. It comes under FPX_O_IR or without a code.
const ORDER_RECEIVED = ['您的订单信息已收到', '中国香港仓库 您的订单信息已收到'];
// These codes relay whatever step a partner reported, from a label to an
// arrival in the destination country, so the wording decides the stage.
// FPX_O_IRD, which no source documents, carries a US partner's scans for USPS.
const WORDED = new Set(['FPX_O_IR', 'FPX_O_IRI', 'FPX_O_IRD']);
// By `normalizeStatusWording` wording. A partner's label can name its own
// waybill: "Waybill generated for …", as Emile words it, and its order data
// the partner it went to: "Order information has been transmitted to DPD."
// Asendia Hong Kong, which flies parcels for 4PX, relays its label, then the
// manifest it makes once the parcel has left 4PX's facility. Helthjem's notice that
// the shop announced the parcel is relayed as "Parcel arrival notified". A line haul's
// "Shipment info received" and a US partner's "Label created" can follow the measuring;
// the shared result reads such a late registration as transit. iMile's order data in
// Italy is "Order submitted.", as iMile's own map reads it, and a partner's number given to the
// order "Tracking number allocated & order ready", in the minute of 4PX's pickup, as is its "Package information is
// created in the system". A partner's order, as its first row,
// can read "Shipping order created.", and the sender's processing of it, seconds after the order's data and before the
// pickup, "Order processed by shipper". Colissimo's record of its label for the last mile in France comes under these codes too.
// Landmark Global's rows for bpost come under them in 4PX's words: its pre-advice "Item deposited to local postal operator",
// beside Landmark's "Item is announced", and its "Your international parcel is ready to be handled by bpost", beside
// Landmark's "Item is ready for transport". Others come in Landmark's own words, as bpost's map reads them: "Shipment
// ready for transport", and "Arrival at facilities" between the flight's departure and its landing.
// A US partner that hands parcels to USPS writes its pickup, arrival and departure under FPX_O_IRD while the parcel is
// still at 4PX's facility, before the flight: on its way, not the parcel's acceptance, which 4PX's own pickup was.
// PostNord's arrival in Sweden comes under them in its own words, after 4PX's partner sent the parcel on from Belgium.
// GLS Spain's "Grabado" is its record of the parcel's data.
const WORDING: ReadonlyMap<string, Stage> = new Map([...[...COLISSIMO_LABEL, ...ORDER_RECEIVED].map((wording) => [wording, 'registered'] as const),
  ['waybill generated', 'registered'], ['order data transmitted', 'registered'],
  ['label creation', 'registered'], ['label created', 'registered'], ['shipping label created', 'registered'], ['manifest created', 'in_transit'], ['parcel arrival notified', 'registered'],
  ['shipment info received', 'registered'], ['order submitted.', 'registered'], ['tracking number allocated & order ready', 'registered'],
  ['package information is created in the system', 'registered'],
  ['shipping order created.', 'registered'], ['order processed by shipper', 'registered'], ['shipment information received', 'registered'], ['grabado', 'registered'],
  ['item deposited to local postal operator', 'registered'], ['your international parcel is ready to be handled by bpost', 'in_transit'],
  ['shipment ready for transport', 'in_transit'], ['arrival at facilities', 'in_transit'],
  ['picked up by shipping partner', 'in_transit'], ['arrived shipping partner facility', 'in_transit'],
  ['departed shipping partner facility', 'in_transit'], ['the shipment item has arrived at the country of destination.', 'in_transit']]);
// A partner's notices relayed under those codes that move nothing: the scan before keeps its stage.
const RELAYED_NOTICES: ReadonlyMap<string, string> = new Map([
  ['expected delivery date updated', "A partner's revised delivery date, in Canada Post's words: the parcel does not move and keeps the stage of the scan before it."],
  ['a preferred location was designated as a reception option for this shipment.',
    "DHL's note that a place to leave the parcel was chosen as a way to receive it, relayed with the sender's data or after the import clearance: a wish, not a movement, so the parcel keeps the stage of the scan before it."],
]);
// DPD Germany's delivery day relayed without a code, its estimate or the day it moved the delivery to.
const DPD_DAY_NOTE = "DPD's delivery day relayed without a code, its estimate or the day it moved the delivery to: not a scan, so the parcel keeps the stage of the scan before it.";
// A partner's rows that move nothing, by code (none without one) and `normalizeStatusWording` wording.
const NOTICES: readonly IntentionalStatusGap[] = [
  { code: 'FPX_I_DRR', wording: 'customs data processed– shipment on route to destination country',
    note: "NZ Post's customs data processed for the import, before the release: administrative, so the parcel keeps the stage of the scan before it." },
  { wording: 'customs data received – shipment on route to destination country',
    note: "The destination's customs data received for the import, relayed without a code while the flight is in the air, seconds before 4PX's coded \"Customs data processed\" (FPX_I_DRR): administrative, so the parcel keeps the stage of the scan before it." },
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
  // GLS Spain's desk work on a parcel its round could not leave, relayed without a code between two rounds.
  { wording: 'retener a espera de solucion',
    note: "GLS Spain keeping the parcel until someone says what to do after a missed delivery: the attempt before it carries the stage, so the parcel keeps the stage of the scan before it." },
  { wording: 'solucionada por usuario',
    note: "GLS Spain's incident answered by the recipient: no movement, so the parcel keeps the stage of the scan before it." },
  { wording: 'pod anotado en dst',
    note: "GLS Spain's proof of delivery filed at the destination agency, a record beside the signature: no movement, so the parcel keeps the stage of the scan before it." },
  // The destination post's data on the item, relayed without a code while the parcel is at 4PX's facility in China.
  { wording: 'information about the item received.',
    note: "A partner's word that it has the item's data, relayed without a code seconds after 4PX's facility took the parcel in: data, not a movement, so the parcel keeps the stage of the scan before it." },
  // A line's flight estimates, relayed without a code beside the flight's own departure (FPX_M_DFOA) and arrival (FPX_M_ATA).
  { wording: 'estimated time of departure',
    note: "The flight's estimated departure, relayed without a code: a forecast, not a movement, so the parcel keeps the stage of the scan before it." },
  { wording: 'estimated time of arrival',
    note: "The flight's estimated arrival, relayed without a code: a forecast, not a movement, so the parcel keeps the stage of the scan before it." },
];
// GLS Spain's answer from the recipient to a missed delivery, what they asked for after two dashes.
const CUSTOMER_SOLUTION = /^facilitada soluci[oó]n por el cliente(?: --.*)?$/;
const SOLUTION_NOTE = "What the recipient asked GLS Spain to do after a missed delivery: no movement, so the parcel keeps the stage of the scan before it.";
// Česká pošta's other messages to the recipient on the parcels it delivers, each naming the event it reports.
const ADDRESSEE_ALERT = /^(?:sms|e-?mail) alert for the addressee\b/;
const ALERT_NOTE = "Česká pošta's text or email to the recipient, naming the event it reports: a message, not a movement, so the parcel keeps the stage of the scan before it.";
// GLS Spain's round that found no one, with the time it was noted and the driver's note: "Ausente (anotado …) --".
const ABSENT = /^ausente(?: \(anotado [^)]*\))?(?: --.*)?$/;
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
  ...[...COLISSIMO_LABEL, ...ORDER_RECEIVED].map((wording) => [wording, 'registered'] as const),
  // Export clearance started, a routine step before the flight and 4PX's coded release ("Export customs clearance
  // complete"): the parcel goes on its way, held by no customs.
  ['export customs clearance started', 'in_transit'],
  // The hand-over to iMile's regional centre for the last mile, not a delivery to the recipient.
  ['transferred to imile or the local carrier', 'in_transit'],
  // SpeedX's scan on its way to the delivering facility, at the same second as SpeedX's own.
  ['in transit to destination facility', 'in_transit'],
  // GOFO's arrival at its sorting centre and departure from its regional hub, relayed beside GOFO's coded copies
  // (612, 411) of the same scans.
  ['arrived at sorting center', 'in_transit'],
  ['departed gofo regional hub', 'in_transit'],
  // GOFO's record of the parcel on its way to its own facility.
  ['in transit to next facility', 'in_transit'],
  // DHL's record of the sender's data for the last leg and of the parcel on its way to DHL, as DHL's own map reads them.
  ['the instruction data for this shipment have been provided by the sender to dhl electronically.', 'registered'],
  ['the instruction data for this shipment have been provided by the sender to dhl electronically', 'registered'],
  ['the shipment is in transit to dhl', 'in_transit'],
  // After the landing: the parcels collected from the airline's terminal, then handed to the delivering partner's
  // warehouse (FPX_D_AAD).
  ['packages have been picked up （包裹已陆续提取）', 'in_transit'],
  // NZ Post's depot sending a parcel it held out again, its event code ("Redel") leading the sentence 4PX gives.
  ['redel item has been sent for redelivery', 'in_transit'],
  ['item has been sent for redelivery', 'in_transit'],
  // The destination's customs release, relayed without a code beside the delivering post's own copy ("Item was
  // released by Customs"): the parcel goes on.
  ['cleared customs', 'in_transit'],
  // The parcel readied for the delivering post, between the clearance warehouse's arrival (FPX_D_AOPC) and the way
  // to that post (FPX_D_STPP).
  ['ready for transit to last mile operator', 'in_transit'],
  // A Swedish partner's parcel at its facility, then at the depot its round leaves from (FPX_D_FAD).
  ['your parcel is on our premises', 'in_transit'],
  ['your parcel arrived at our delivery depot', 'in_transit'],
  // The goods loaded for the flight, after the hand-over to the airline (FPX_M_HA) and before the departure (FPX_M_DFOA).
  ['goods have been loaded', 'in_transit'],
  // Ecoscooting's last mile, beside Ecoscooting's own coded copies of the same scans: its sorting centre sending the
  // parcel on (SC_OUTBOUND), its delivering partner taking it over days after 4PX's pickup (SL_ACCEPT), and its round
  // (LM_DELIVERY_DEPART).
  ['your shipment has been processed at sorting center and ready for shipping', 'in_transit'],
  ['your shipment has been accepted by delivery carrier', 'in_transit'],
  ['your shipment is out for delivery', 'out_for_delivery'],
  // Colissimo's local sorting site on the morning of the delivery, before its round.
  ['votre colissimo est en cours de traitement sur le site de tri local.', 'in_transit'],
  // USPS's departure, relayed without a code.
  ['departed usps facility', 'in_transit'],
  // Česká pošta's text message that the time to collect the parcel is running out: the parcel waits at its post office.
  ['sms alert for the addressee - forthcoming end of collection time.', 'ready_for_pickup'],
  // Emile's problem without a remark and its delay on the way, in Canada, beside its own coded copies (60, 69).
  ['delivery exception', 'exception'],
  ['delivery may be delayed due.parcel delayed', 'in_transit'],
  ['delivery may be delayed due.processing', 'in_transit'],
  // J&T Malaysia taking the parcel over for the last mile: a hand-over, not its acceptance.
  ['package is received by j&t', 'in_transit'],
]);
// J&T Malaysia's transfers, each naming its centre or its own branch, the "drop point" its couriers leave from.
const JT_TRANSFER = /^package is (?:arrived to|departing from) (?:transit center|drop point) \S.{0,60}$/;

// A partner's systems holding the shipment's data before the parcel reaches it, relayed without a code:
// "Shipment received in … systems (not arrive in …)". A pre-advice before the pickup; when 4PX hands the
// parcel on and the next partner's systems get it, the shared result reads that late registration as transit.
const PRE_ADVICE = /^shipment received in \S+ systems \(not arrive in [^)]+\)$/;
// Ecoscooting's missed delivery (LM_DELIVERY_FAILURE), its reason in brackets: "[Recipient not at home]".
const FAILED_ATTEMPT = /^your shipment delivery attempt failed \[[^\]]+\]$/;
// On a line China Post flies, its rows come in Chinese and mostly without a code: they read as China Post's own map
// reads them, the exchange office sending the item back ("【…】退回") as a problem.
const uncodedStage = (wording: string): Stage | undefined => listed(UNCODED, wording)
  ?? (PRE_ADVICE.test(wording) ? 'registered' : JT_TRANSFER.test(wording) ? 'in_transit' : FAILED_ATTEMPT.test(wording) ? 'failed_attempt' : chinaPostRelayedStage(wording));
// iMile's rows after its station's name, "【Sample Station】": the parcel back at the station after a run, as iMile's own
// map reads it (`readImileStationReturns` settles it against the row before), and its driver being given the parcel the
// evening before the round, or a hub sending it on.
const IMILE_BACK = /^【[^】]{1,60}】 ?back (?:to ds|at the delivery station)\.?$/;
const IMILE_BEFORE_ROUND = /^【[^】]{1,60}】 ?(?:dispatch task assigned to da|shipment dispatched)\.?$/;
// The same pre-advice also comes under FPX_D_TDS, before the pickup and again after the hand-over to the airline.
const codedPattern = (code: string, wording: string): Stage | undefined => (code === 'FPX_D_TDS' && PRE_ADVICE.test(wording) ? 'registered'
  : code === 'FPX_D_FAD' && ABSENT.test(wording) ? 'failed_attempt'
  : code === 'FPX_O_RR' && IMILE_BACK.test(wording) ? 'failed_attempt'
  : code === 'FPX_D_SD' && IMILE_BEFORE_ROUND.test(wording) ? 'in_transit' : undefined);

export interface FourPxStatus extends ClassifiedStatus {
  source: string;
}

export function fourPxStatus(code: string, description = ''): FourPxStatus | undefined {
  const restaged = listed(RESTAGED, `${code}\u0000${normalizeStatusWording(description)}`) ?? codedPattern(code, normalizeStatusWording(description));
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
  return listed(WORDING, wording) ?? (LABEL_FOR.test(wording) ? 'registered' : undefined);
}

/**
 * What the map says about one scan: a code it maps, the known wording of a
 * code that relays a partner's step, or a codeless scan it knows. Other
 * wording under those codes is left to the shared rules.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (!code) return uncodedStage(wording);
    return listed(RESTAGED, `${code}\u0000${wording}`) ?? codedPattern(code, wording) ?? CODES.get(code)?.stage ?? (WORDED.has(code) ? wordedStage(wording) : undefined);
  },
  gaps: NOTICES,
  gapNote: (code, wording) => {
    if (!code) return DPD_DE_DAY_ANNOUNCEMENT.test(wording) ? DPD_DAY_NOTE : CUSTOMER_SOLUTION.test(wording) ? SOLUTION_NOTE : ADDRESSEE_ALERT.test(wording) ? ALERT_NOTE : undefined;
    return WORDED.has(code) ? RELAYED_NOTICES.get(wording) : undefined;
  },
};
