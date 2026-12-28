import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { yweRelayedStage } from '../ywe/status.js';

/**
 * DHLink's standard nodes, by the `nodeCode` a row carries. The warehouse
 * lines (WH), the ePacket line (EUBJ) and the postal line (J) name their nodes
 * alike; FA001 to DE001 are the steps of the tracking page's progress rail.
 * "Dispatched" is the warehouse's or the collection point's receipt; TQ001 is
 * the last-mile partner taking the parcel over.
 */
const NODE_CODES: ReadonlyMap<string, Stage> = new Map([
  ['WH001', 'accepted'],
  ['EUBJ007', 'accepted'],
  ['WH011', 'in_transit'],
  ['EUBJ009', 'in_transit'],
  ['FA001', 'in_transit'],
  ['EUBJ010', 'in_transit'],
  ['AD001', 'in_transit'],
  ['TQ001', 'in_transit'],
  // A US line's rail, the same nodes with WC ahead.
  ['WCTQ001', 'in_transit'],
  ['QG001', 'in_transit'],
  // Import clearance done, before the last-mile partner takes the parcel.
  ['QG002', 'in_transit'],
  ['JH001', 'in_transit'],
  ['J013', 'out_for_delivery'],
  // The rail's "Pending delivery", which DHLink words "Out for delivery": in transit unless the round came before
  // it (`dhlinkRound`).
  ['DE002', 'in_transit'],
  ['J014', 'delivered'],
  ['DE001', 'delivered'],
]);

/** The same nodes by name, for a line whose codes the map does not know yet. */
const NODE_NAMES: ReadonlyMap<string, Stage> = new Map([
  ['dispatched', 'accepted'],
  ['outbound', 'in_transit'],
  ['origin leaving', 'in_transit'],
  ['original leaving', 'in_transit'],
  ['destination arrived', 'in_transit'],
  ['pending delivery', 'in_transit'],
  ['delivered', 'delivered'],
]);

/**
 * DHLink's own wordings, the English that EMS relays beside China Post's
 * scans and GOFO's relayed scans, where the shared rules would read them
 * otherwise or not at all.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['arrive at the collection warehouse', 'accepted'],
  ['the collection warehouse has completed sorting', 'accepted'],
  ['package received & scanned at warehouse', 'accepted'],
  // Arrived and waiting for its pallet to be broken down.
  ['抵达待拆板', 'in_transit'],
  ['package received and scanned at warehouse', 'accepted'],
  ['parcel handed over to carrier,waiting for transportation', 'accepted'],
  // A line's collection point and its domestic warehouse, before export.
  ['the goods arrive at the receiving point', 'accepted'],
  ["package received & scanned at carrier's domestic warehouse.", 'accepted'],
  ["package depart carrier's domestic warehouse.", 'in_transit'],
  // China Post's receipt (中国邮政 已收取邮件).
  ['package received', 'accepted'],
  ['the package has sent from the warehouse', 'in_transit'],
  ['package departed from the warehouse', 'in_transit'],
  ['flight departure', 'in_transit'],
  ['the flight has taken off', 'in_transit'],
  ['the flight has arrived and the board is being dismantled', 'in_transit'],
  ['flight arrival', 'in_transit'],
  // Import clearance is done and the parcel moves on.
  ['customs clearance completed', 'in_transit'],
  ['customs import clearance completed, awaiting pickup by local carrier', 'in_transit'],
  ['customs import clearance completed，awaiting pickup by local carrier', 'in_transit'],
  // Clearance under way, here days after the last-mile partner's pickup and before the destination's inspection.
  ['customs clearance in progress', 'customs'],
  // The line's own rows in Chinese, or in Chinese and English after a slash: its receipt and departure scans after the
  // domestic warehouse, the hand-over to the airline, the take-off and the landing.
  ['收货扫描', 'in_transit'],
  ['离开扫描', 'in_transit'],
  ['移交航司/transfer to airline', 'in_transit'],
  ['航班已起飞/the flight has taken off', 'in_transit'],
  ['航班已到达/the flight has arrived', 'in_transit'],
  // The US partners after the hand-over: on the way to DHL, then USPS's facility.
  ['shipment in transit to dhl', 'in_transit'],
  ['arrived at usps facility', 'in_transit'],
  ['departed usps facility', 'in_transit'],
  // The hand-over to the US partner, first announced, then made.
  ['ups/usps/fedex', 'in_transit'],
  // On its way to the last-mile partner after import clearance, on a US line SwiftX delivers.
  ['in transit to service provider', 'in_transit'],
  ['货物已交ups/usps/fedex,the goods have been delivered to ups/usps/fedex', 'in_transit'],
  // GOFO's scans in its own words, which DHLink relays on a US line GOFO delivers.
  ['shipping label created', 'registered'],
  ['arrived at gofo regional hub', 'in_transit'],
  ['loaded on vehicle', 'in_transit'],
  ['departed gofo regional hub', 'in_transit'],
  ['in transit to next facility', 'in_transit'],
  ['arrived at gofo delivery station', 'in_transit'],
  ['arrived at gofo regional destination facility', 'in_transit'],
  // A facility's departure in English with its Chinese (快件已操作完成, "the parcel's processing is done"), after the
  // shipment's data and before the warehouse's departure.
  ['shipment departed from facility(中文:快件已操作完成)', 'in_transit'],
  // The sender's order, before DHLink's warehouse has the parcel.
  ['your package is being prepared by the sender and will be handed over to us soon', 'registered'],
  // The trucking between hubs after the last-mile pickup, and the hand-over to the last-mile carrier after the release.
  ['in transit to the destination hub', 'in_transit'],
  ['handed over to last-mile carrier', 'in_transit'],
  // A US line's trucking between its origin and destination hubs, before the last-mile carrier picks the parcel up.
  ['arrived at origin hub', 'in_transit'],
  ['departed origin hub', 'in_transit'],
  ['arrived at destination hub', 'in_transit'],
  ['departed destination hub', 'in_transit'],
  // Its last-mile warehouse, then the delivery round.
  ['arrived at warehouse', 'in_transit'],
  // The flight landed in the destination country.
  ['package arrived at destination country', 'in_transit'],
  // After the landing, the airport's cargo handling running late: held up, not back at the order.
  ['cargo handling delay', 'in_transit'],
  // The last-mile partner's depot taking in the parcel the line handed over.
  ['shipment received in depot', 'in_transit'],
  // The last-mile carrier's pickup on a row without DHLink's node, then its local facility's receipt.
  ['package picked up by last-mile carrier', 'in_transit'],
  ['parcel received by local facility.', 'in_transit'],
  ['parcel received by transit facility.', 'in_transit'],
  ['parcel departed from facility.', 'in_transit'],
  ['parcel departed from local facility.', 'in_transit'],
  // The US line's order, before its warehouse has the parcel.
  ['shipping order created.', 'registered'],
  // A US line's data and label, minutes after DHLink's warehouse receipt: no step back.
  ['parcel information received', 'registered'],
  ['label created', 'registered'],
  ['out for delivery', 'out_for_delivery'],
  // China Post hands the dispatch to the airline after taking the parcel.
  ['handed over to airlines', 'in_transit'],
  // DHLink's own nodes QG001 and JH001: export clearance, then the hand-over to the airline.
  ['customs export clearance completed', 'in_transit'],
  ['package handed over to airline', 'in_transit'],
  // Its line's own hand-over to the airline, in Chinese then English, days after JH001 and before the line haul.
  ['货物移交航司shipment handover to airline', 'in_transit'],
  // The airline's booking after that hand-over, before the flight; the hand-over to the destination's local
  // provider after its pickup, before the round.
  ['to be shipped by airline', 'in_transit'],
  ['hand it over to local service provider, waiting for pickup', 'in_transit'],
  // The same hand-over in Chinese (交本地服务商, "hand over to the local provider"), its English a loose translation.
  ['交本地服务商/contact local service providers', 'in_transit'],
  ['item presented to customs', 'customs'],
  // Export customs released the item (出口海关/放行).
  ['item returned from customs?', 'in_transit'],
  // China Post's 安排投递 abroad.
  ['scheduled for delivery', 'out_for_delivery'],
  // A line's warehouse in China bagging the parcel, its master air waybill, its departure from
  // the warehouse and the flight's from the airport, in DHLink's English.
  ['warehouse scanning bagging', 'in_transit'],
  ['master airway bill number received', 'in_transit'],
  // The same two steps worded another way.
  ['warehouse scanned & bagged', 'in_transit'],
  ["the flight's air waybill has been received", 'in_transit'],
  ['leave the warehouse', 'in_transit'],
  ['departed from airport of origin', 'in_transit'],
  ['departed from origin airport', 'in_transit'],
  ['the cargo is being unloaded from its pallets', 'in_transit'],
  // The same with its Chinese ahead, run together, in DHLink's own English.
  ['拆板中dismantling the board', 'in_transit'],
  // A European partner's linehaul after the flight.
  ['linehaul transit; parcel has entered the linehaul network.', 'in_transit'],
  // Pactic's record of the parcel's data: a registration before DHLink's scans, no step back after them.
  ['data received; data transferred and received by carrier', 'registered'],
  // PostNord's pre-advice on a line to Sweden, with or without its full stop, the day before DHLink's warehouse scan:
  // the shipper's data, as PostNord's own map reads it.
  ['we have received a notification from your shipper that they are preparing an item for you. the tracking information will be updated when the parcel is handed over to postnord', 'registered'],
  ['we have received a notification from your shipper that they are preparing an item for you. the tracking information will be updated when the parcel is handed over to postnord.', 'registered'],
  // A line's rows in English without a node, before its flight: the receiving point, as its longer
  // wording says, the transfer to the airport, the airport terminal holding the mail, and China's
  // export clearance.
  ['arrive at the receiving point', 'accepted'],
  ['transferring to the airport', 'in_transit'],
  ['terminal, arrival terminal, mail in transit', 'in_transit'],
  ['customs clearance completed cn', 'in_transit'],
  ['parcel departed from transit facility.', 'in_transit'],
  ['in transit to next facility.', 'in_transit'],
  ['flight arrived at destination country port', 'in_transit'],
  ['package in transit to destination country', 'in_transit'],
  ['customs released', 'in_transit'],
  ['the flight has arrived and its cargo is being unloaded', 'in_transit'],
  // DHLink's warehouse taking the parcel in, its departure after it the same day; a later intake is transit.
  ['item inbound in sorting center.', 'accepted'],
  ['item outbound in sorting center.', 'in_transit'],
  ['picked up at destination airport', 'in_transit'],
  // The last-mile carrier's sorting centre, days after the hand-over to it.
  ['arrived at sorting center', 'in_transit'],
  ['the package left sorting center', 'in_transit'],
  ['package departed from sorting center', 'in_transit'],
  // The parcel back at the sorting center after a round that failed, with the promise of another delivery: the
  // failed attempt has its own row before it.
  ['your package has been back to the sorting center, type: other reason. we will arrange delivery again asap. please be patient and keep in touch.', 'in_transit'],
  // Weeks after that, the parcel waiting at the sorting center to be loaded for its return to the sender: a return
  // under way, as the shared rules read one.
  ['package awaiting loading back to the sender', 'exception'],
  // The line's translations of a load planned for its flight (配载) and of the airline taking it (航司收货).
  ['soliciting investment and distribution', 'in_transit'],
  ['receiving by airlines', 'in_transit'],
  // GOFO's last mile getting the parcel ready for its round, hours or days before the round itself.
  ['preparing for delivery', 'in_transit'],
  // Then GOFO's round itself.
  ['courier is out for delivery', 'out_for_delivery'],
  // DHL's round in Germany, as DHLink words it: at the second DHL's own tracker loads the parcel onto the delivery vehicle.
  ['loaded to movement / tour vehicle', 'out_for_delivery'],
  // A feed's slip for its round, which DHLink words "Out for delivery".
  ['out of delivery', 'out_for_delivery'],
  // USPS taking the parcel from the line that carried it, beside DHLink's node for the last-mile partner's pickup.
  ['accepted at usps facility', 'in_transit'],
  // After the pickup at the destination airport, the consolidation broken down for import clearance: a delay at
  // that step holds the parcel in customs, while the pallets' breakdown itself is handling before clearance.
  ['customs deconsolidation delay', 'customs'],
  ['pallet deconsolidation in progress', 'in_transit'],
  // An operation centre's arrival and departure scans in Chinese.
  ['快件到达作业中心', 'in_transit'],
  ['快件离开作业中心', 'in_transit'],
]);

/** DHLink's and China Post's scans in Chinese, and a relayed USPS notice. */
const PATTERNS: readonly (readonly [RegExp, Stage])[] = [
  // The order a line on the Hualei platform writes when the parcel's data reaches it: before any
  // scan, DHLink's shipper data; after DHLink's scans, the line DHLink booked, which the parser
  // keeps from stepping back.
  [/^货物电子信息已经?收到$/, 'registered'],
  [/^已入库$/, 'accepted'],
  [/已收取邮件$/, 'accepted'],
  [/^已出库$/, 'in_transit'],
  [/^邮件(?:到达|离开)/, 'in_transit'],
  // A flight within China, and an office sending the item back after a security check, which it then sends on.
  [/^邮件已乘机由【[^【】]+】飞往【[^【】]+】$/u, 'in_transit'],
  [/^【[^【】]+】退回(?:[，,]\s?备注[:：].+)?$/u, 'exception'],
  // The goods sent on to a city or airport, and their arrival there, after the warehouse's departure.
  [/^货物(?:发往|到达)[\u4e00-\u9fff]{1,20}$/, 'in_transit'],
  [/完成分拣/, 'in_transit'],
  [/^揽投配发$/, 'in_transit'],
  [/^航空公司(?:接收|启运)$/, 'in_transit'],
  [/^飞机(?:到达)?进港$/, 'in_transit'],
  [/^已交承运商运输$/, 'in_transit'],
  [/已出口直封$/, 'in_transit'],
  [/^出口海关\/放行$/, 'in_transit'],
  // China's export clearance done ("domestic clearance"), as its QG001 node words it in English, and its export declaration.
  [/^国内清关完成$/, 'in_transit'],
  [/^出口申报完成$/, 'in_transit'],
  // At the airport waiting for a flight, in Chinese with DHLink's English.
  [/^arriving at the airport - arranging flights\b|^到达机场-安排航班中$/, 'in_transit'],
  [/^到达寄达地(?:处理中心)?$/, 'in_transit'],
  // Collected at the destination port after import clearance, though its English says a delivery was made.
  [/^目的港已提货/, 'in_transit'],
  [/^离开【[^】]*】处理中心$/, 'in_transit'],
  [/^送交出口海关$/, 'customs'],
  // A line's own rows in Chinese, most with its English after them: the collection point and the
  // operation centre, the warehouse's intake and customs' release before the flight, the flight,
  // the dispatch unpacked and collected, import clearance, then the destination warehouse and the
  // hand-over to the local carrier.
  [/^到达收货点$/, 'accepted'],
  // DHLink's warehouses after its receipt: one in China before export ("您的物品已到达华东仓"), and one in
  // the destination country after import clearance ("Your item arrived at … warehouse").
  [/^您的物品已(?:到达|离开).{1,30}仓$/, 'in_transit'],
  [/^your item arrived at .{1,120} warehouse$/, 'in_transit'],
  [/^货物离开操作中心$/, 'in_transit'],
  // A line's hand-over for export clearance ("移交出口清关中,Transferred for export customs clearance"), its wait for a
  // flight ("waiting for a flight to be arranged") and the flight's loading ("flight loaded"), before the clearance's end.
  [/^移交出口清关中(?:[,，]|$)/, 'in_transit'],
  [/^等待安排航班$/, 'in_transit'],
  // The same wait after the export clearance ("arranging a flight").
  [/^安排航班中$/, 'in_transit'],
  [/^航班已配载$/, 'in_transit'],
  [/^进仓时间[:：]/, 'in_transit'],
  [/^通关放行[;；]/, 'in_transit'],
  [/^航班起飞[,，]/, 'in_transit'],
  [/^航班已落地[;；]/, 'in_transit'],
  [/^拆板提货中[;；]/, 'in_transit'],
  [/^拆板清关中[;；]/, 'customs'],
  // The same under way as the flight lands, in the English of its feed.
  [/^the flight has arrived, customs clearance and unpacking are underway$/, 'customs'],
  // The broker at the destination has the parcel, before customs releases it.
  [/^customs clearance agent received the shipment\b/, 'customs'],
  // The destination's customs inspecting the parcel and holding it, in Chinese, and the hold in English between them.
  [/^目的国海关查验$/, 'customs'],
  // Import clearance in progress ("parcel in clearance"), after the arrival in the destination country.
  [/^包裹清关中$/, 'customs'],
  // Handed to the post office that delivers it ("parcel handed to the post office"), after the import clearance:
  // 交付 is a hand-over here, not a delivery to the recipient.
  [/^包裹已交付邮局$/, 'in_transit'],
  [/^海关扣关$/, 'customs'],
  [/^package has been detained\.?$/, 'customs'],
  [/^清关完成[,，]交仓中/, 'in_transit'],
  [/^货物已交仓[,，]/, 'in_transit'],
  // The parcel handed to a warehouse after the import clearance, without more words.
  [/^已交仓$/, 'in_transit'],
  // Import clearance done ("货物已清关完成，Import customs clearance complete"), with a space after the comma or none.
  [/^货物已清关完成[,，] ?import customs clearance complete$/, 'in_transit'],
  [/^包裹交接给本地物流商处理/, 'in_transit'],
  [/安排投递$/, 'out_for_delivery'],
  [/已妥投$/, 'delivered'],
  // USPS's attempt, relayed after the post office's place.
  [/\bno access to delivery location$/, 'failed_attempt'],
  // GOFO's attempt after its round, with the reason after "type:" and a promise to deliver again.
  [/^delivery failed, type: [^.]{1,80}\./, 'failed_attempt'],
  // UniUni's sorting hub, its processing there and its transit scans, relayed with or without the hub's place first.
  [/^(?:[^,]{1,60}, )?parcel received at uniuni sorting hub\.?$/, 'in_transit'],
  [/^(?:[^,]{1,60}, )?parcel processed\.?$/, 'in_transit'],
  [/^(?:[^,]{1,60}, )?parcel scanned and in transit\.?$/, 'in_transit'],
  // A European partner's hub, named by its code.
  [/^arrived to [a-z0-9]{2,10} hub$/, 'in_transit'],
  // A US line's landing, named by the airport after the state: "Arrived at US IL … Airport".
  [/^arrived at us [a-z]{2} [a-z][a-z .'-]{1,80} airport$/, 'in_transit'],
  // The last-mile carrier's facility taking the parcel in after its pickup, named by its code.
  [/^parcel received by [a-z]{2,6}\d{1,3}\.?$/, 'in_transit'],
  // A line's transit centre in China, named by its city, with the city it stands in after it.
  [/^arrive at [a-z ]{2,30} transit cent(?:er|re)(?:, [a-z ]{2,30})?$/, 'in_transit'],
];

// A state with its ZIP code, as relayed USPS rows name the office: the state stays.
const STATE_ZIP = /\b([A-Z]{2})[ ,;]+\d{5}(?:-\d{4})?\b/g;
// British and Canadian postcodes.
const POSTCODE = /\b(?:[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|[A-Z]\d[A-Z] ?\d[A-Z]\d)\b/g;
/** Contact or signature details a relayed post can append, to the end of the row. */
export const CONTACT = /(?:投递员|快递员|派送员|联系电话|电话[:：]|手机[:：]|签收人[:：]|代收人[:：]|收件人[:：]|signed (?:for )?by\b|signature[:：]|\btel(?:ephone)?[:.：]|\bphone[:：])[\s\S]*$/i;

export function withoutPostcodes(value: string): string {
  return value.replace(STATE_ZIP, '$1').replace(POSTCODE, '').replace(/\s+/g, ' ').trim();
}

/** The words a row's stage is read from, before any contact or signature details and without its postcodes. */
export function dhlinkWording(text: string): string {
  return withoutPostcodes(text.replace(CONTACT, '')).replace(/[\s,，;；:：(（]+$/, '');
}

/** The same words of a normalized, lower-case wording; the whole of it when it holds nothing else. */
const normalizedWords = (wording: string): string => normalizeStatusWording(dhlinkWording(normalizeStatusWording(wording).toUpperCase())) || normalizeStatusWording(wording);

// YWE's scans, on a line to the US whose last leg it is, take YWE's own reading.
function wordingStage(wording: string): Stage | undefined {
  const key = normalizedWords(wording);
  return WORDINGS.get(key) ?? PATTERNS.find(([pattern]) => pattern.test(key))?.[1] ?? yweRelayedStage(key);
}

// DHLink's own nodes in Chinese, in the English it words them in elsewhere: QG001 for China's export clearance.
const ENGLISH: ReadonlyMap<string, string> = new Map([
  ['国内清关完成', 'Customs export clearance completed'],
  ['到达机场-安排航班中', 'Arriving at the airport - arranging flights'],
]);

/** The English shown for DHLink's own wording in Chinese, or for a wording in both languages, its English half. */
export function dhlinkEnglish(wording: string): string | undefined {
  const text = wording.replace(/\s+/g, ' ').trim();
  const english = ENGLISH.get(text);
  if (english) return english;
  const split = text.lastIndexOf('/');
  const half = split > 0 ? ENGLISH.get(text.slice(split + 1).trim()) : undefined;
  return half && normalizeStatusWording(half) === normalizeStatusWording(text.slice(0, split)) ? text.slice(0, split).trim() : undefined;
}

// USPS's record of the label a US line's order makes, relayed while DHLink's warehouse in China still has the parcel,
// with the label's town first: "<town>, <state>, USPS Awaiting Item, Shipping Label Created -> A shipping label has been
// prepared for your item. …". It moves nothing and names no place the parcel has been.
const USPS_LABEL = /^(?:[^,]{1,60}, [a-z]{2}, )?(?:usps awaiting item, shipping label created|shipping label created, usps awaiting item)(?:$|\s*->|[.,])/;

/** Whether a row is USPS's label notice, which keeps the stage of the scan before it and drops its place. */
export const dhlinkNotice = (wording: string): boolean => USPS_LABEL.test(normalizedWords(wording));

/** The flight DHLink books the parcel on, written before it: no scan, so the adapter drops the row. */
export const FLIGHT_BOOKED = /^预计配载航班(?:\d{1,2}月\d{1,2}日|时间[:：])/;

// The airline announces a later departure without reporting a new movement.
const FLIGHT_DELAY_NOTICE = /^flight delayed\. estimated departure:\s*\S/;
// The day DHLink expects the flight to leave ("Estimated flight departure: 11th.") or, once it is late, the next one
// ("航班延误，预计9号航班"), written after the hand-over to the airline: a forecast, not a movement.
const FLIGHT_ESTIMATE = /^(?:estimated flight departure:\s*\S|航班延误[,，]预计[^,，]{1,12}航班$)/;

/**
 * A row's stage: its node, by code then by name, DHLink's map of the wording,
 * else the shared rules, which read the partners' relayed English. Null when
 * nothing reads it.
 */
export function dhlinkStage(code: string, name: string, wording: string): ClassifiedWording | null {
  if (!NODE_CODES.has(code) && dhlinkNotice(wording)) return null;
  const mapped = NODE_CODES.get(code) ?? NODE_NAMES.get(normalizeStatusWording(name)) ?? wordingStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (FLIGHT_DELAY_NOTICE.test(normalizeStatusWording(wording)) || FLIGHT_ESTIMATE.test(normalizeStatusWording(wording))) return null;
  const worded = classifyWording(wording, 'pending');
  return worded.source === 'none' ? null : worded;
}

/** Whether a code is one of DHLink's nodes: the rows of one node at one clock are one scan, whatever their words. */
export const dhlinkNode = (code: string): boolean => NODE_CODES.has(code);

/** A node's stage from its row's words, but for a receipt or a label, which come before what the node says. */
function nodeStage(code: string, wording: string): Stage | undefined {
  const [node, worded] = [NODE_CODES.get(code), dhlinkNotice(wording) ? undefined : wordingStage(wording)];
  return node && (!worded || worded === 'accepted' || worded === 'registered') ? node : worded;
}

/**
 * What a node's row can stand for instead of the node's own step, by its feed's words (`originalInfo`), with the words
 * shown for it. DHLink words a clearance under way as one completed, a wait at the airport or a customs release as the
 * step after it, and a flight it expects as the hand-over to the airline. A feed's words that are not here say the
 * node's own step, or nothing the map knows, and DHLink's stay. They are read without the stop that ends them.
 */
const FEED_STEPS: readonly (readonly [RegExp, string])[] = [
  [/^customs clearance in progress$/i, 'Customs clearance in progress'],
  [/^(?:[A-Z]{3}, )?customs clearance agent received the shipment\b.*$/i, 'Customs clearance agent received the shipment'],
  [/^customs (?:released|clearance to release)$/i, 'Customs released'],
  // China's export customs, in Chinese, in English or in both; "domestic" is China.
  [/^(?:出口海关\/放行|(?:出口|国内)清关完成)?\s*(?:(?:export|domestic) customs clearance completed)?$/i, 'Customs export clearance completed'],
  [/^送交出口海关$/, 'Item Presented to Customs'],
  [/^arriving at the departure airport in the process of arranging$/i, 'Arriving at the airport - arranging flights'],
  [/^(?:航空公司接收|handed over to airline)$/i, 'Package handed over to airline'],
  // The flight DHLink expects to put the parcel on, before it leaves.
  [/^(?:预计[^A-Za-z]*)?(expected flight on [A-Za-z0-9 ]{3,30})$/i, '$1'],
  [/^flight ETD [A-Za-z]{3,9} \d{1,2}$/i, '$&'],
  [/^航班已到达[,，]清关拆板中.*$/, 'The flight has arrived, customs clearance and unpacking are underway'],
  // Collected at the destination port, though its English says a delivery was made.
  [/^目的港已提货.*$/, 'Picked up at destination airport'],
  [/^shipping label created$/i, 'Shipping Label Created'],
  [/^arrived at gofo regional hub$/i, 'Arrived at GOFO Regional Hub'],
  [/^accepted at usps facility$/i, 'Accepted at USPS Facility'],
  [/^(?:handed over to last-mile carrier|delivered to local carrier)$/i, 'Handed over to last-mile carrier'],
];

// What a feed adds to its words: them again after a label for Chinese, whom to ask about the delivery, and the fields of
// the door code and number.
const FEED_ENDS = /\s*(?:\(中文[:：].*\)$|\.?\s*\b(?:for delivery issues\b|if you have any questions, please contact\b).*$|,\s*PIN:.*$)/gis;
/** Where the partner left a delivered parcel: "Delivered, Door/Yard", "Delivered. Position: Front door", "Parcel has been delivered.(Front door)". */
const LEFT_AT = new RegExp(String.raw`^(?:[^,]{1,60}, ){0,2}(?:parcel has been )?delivered(?:,| by|\. ?position:|\. ?\()\s?(In/At Mailbox|Mailbox|Front Door(?:/Porch)?|Porch`
  + String.raw`|Door/Yard|Parcel Locker|PO Box|Mail Room|Front Desk/Reception(?:/Mail Room)?|Garage(?:[ /or]+Other [A-Za-z/ ]+? at Address)?|Left with Individual|To Agent`
  + String.raw`|Other secured locations?)(?=\s*(?:[.)]|->|$))`, 'i');

/** Where the parcel was left, as a delivery's words say it, or nothing. */
export const dhlinkLeftAt = (wording: string): string => LEFT_AT.exec(wording)?.[1] ?? '';

/** What a node's feed says of its scan. */
export interface DhlinkFeed {
  readonly stage: Stage;
  readonly source: string;
  /** The feed's words, without what it adds to them. */
  readonly words: string;
  /** The words to show instead of DHLink's, when they say something else or more, and the feed's when those are other words. */
  readonly shown?: { readonly description: string; readonly original_description?: string };
}

/**
 * What the feed's own words say of a node's scan, null when they settle nothing beside DHLink's. The round's node and the
 * delivery's take any words the partners' relayed rows are read by: a round and a delivery told in them are real, and
 * DHLink's words stay unless the feed says where the parcel was left. DHLink's own words again, or "Delivered" alone, are
 * no proof of either.
 */
export function dhlinkFeed(code: string, own: string, original: string): DhlinkFeed | null {
  // Some feeds leave a joiner no one sees between a month and its day ("Dec 17").
  const words = original.replace(FEED_ENDS, '').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').replace(/\.$/, '').trim();
  const node = NODE_CODES.get(code);
  if (!node || !words || words === own || words.toLowerCase() === 'delivered') return null;
  const partner = code === PENDING_DELIVERY || code === DELIVERED_NODE;
  const step = FEED_STEPS.find(([pattern]) => pattern.test(words));
  const description = step ? words.replace(...step) : words;
  const read = partner ? dhlinkStage('', '', description) : null;
  if (!read && !step) return null;
  // Beside the round's node or the delivery's, a receipt, a label or a step without a stage comes after the parcel moved on.
  const said = partner ? read?.stage ?? 'in_transit' : nodeStage(code, description)!;
  const stage = partner && (said === 'accepted' || said === 'registered') ? 'in_transit' : said;
  const same = description === own || (stage === (code === PENDING_DELIVERY ? 'out_for_delivery' : 'delivered') && !dhlinkLeftAt(words));
  if (same && !partner) return null;
  const shown = same ? {} : { shown: { description, ...(description === words ? {} : { original_description: words }) } };
  return { stage, source: read?.source ?? 'carrier_map', words, ...shown };
}

/**
 * The rail's "Pending delivery" (`DE002`), which DHLink words "Out for delivery". DHLink records it once the last-mile
 * partner has the parcel, not when that partner's round starts: straight after the partner's pickup it can come a day
 * or more before the partner's first hub scan, beside the partner's scans between its hubs a day or more before the
 * round, and after DHLink's own trucking and warehouse on a US line it has stood for days with nothing after it. Only
 * the round itself says the parcel is out for delivery.
 */
export const PENDING_DELIVERY = 'DE002';
/** DHLink's name for that node, shown for one that is not the round. */
export const PENDING_SHOWN = 'Pending delivery';
/** DHLink's words for its import clearance (`QG002`), and the ones shown for it at a place in China, before the flight. */
export const IMPORT_CLEARED = /^customs import clearance completed\b/i;
export const CLEARED_SHOWN = 'Customs clearance completed';
/** GOFO's own words for its truck to the next hub, shown for the one DHLink words "Out for delivery". */
export const NEXT_HUB_WORDS = 'In Transit to Next Facility';

/**
 * The rail's "Delivered" (`DE001`). DHLink writes it by the last-mile partner's code, and not only for a delivery: the
 * partner's arrival at its station, the shop where a parcel waits for its recipient and a scan before the round have
 * come as "Shipment has delivered". The adapter reads it beside the parcel's other scans.
 */
export const DELIVERED_NODE = 'DE001';
/** What is shown for that node, by its stage, when the scans around it show it was no delivery: not DHLink's "Shipment has delivered". */
export const NO_DELIVERY_WORDS: Readonly<Record<string, string>> = { in_transit: 'In transit', ready_for_pickup: 'Ready for pickup' };

/** Whether a pending delivery comes after the round: an older scan already reads out for delivery. */
export function dhlinkRound(older: readonly { stage?: string | null }[]): boolean {
  return older.some((scan) => scan.stage === 'out_for_delivery');
}

// The destination warehouse's stocktaking holding the parcel up: no step.
const STOCKTAKING = /^stocktaking delay\.?$/;
// The line's record that the parcel was pre-advised to it, "已预报", written after the warehouse's receipt: no step.
const PRE_ADVISED = /^已预报$/;
// A clock alone in brackets, written after the hand-over to the airline: it names no step.
const CLOCK_ONLY = /^\(\s*\d{1,2}[:：]\d{2}\s*\)$/;
// A row with no wording, only the empty label for its Chinese: it names no step.
const EMPTY_CHINESE = /^\(\s*中文\s*[:：]\s*\)$/;

/** Whether a row holds no words, only a clock in brackets or the empty label for its Chinese. */
export const dhlinkWordless = (wording: string): boolean => CLOCK_ONLY.test(wording) || EMPTY_CHINESE.test(wording);

export const statusMap: CarrierStatusMap = {
  // The adapter stages a pending delivery and a delivery by the scans around it, which a row does not keep.
  stage: (code, wording) => (code === PENDING_DELIVERY || code === DELIVERED_NODE ? undefined : nodeStage(code ?? '', wording)),
  gaps: [{ code: PENDING_DELIVERY, note: 'Pending delivery, worded "Out for delivery": recorded once the last-mile partner has the parcel, often a day or more before that partner\'s round, so in transit unless the round came before it.' },
    { code: DELIVERED_NODE, note: 'Delivered, worded "Shipment has delivered": DHLink also writes it for a partner\'s arrival at its station or at the shop where the parcel waits, so a delivery unless the scans around it say otherwise.' }],
  gapNote: (_code, wording) => (FLIGHT_BOOKED.test(wording)
    ? 'The flight the parcel is booked on, any date, not a movement: the adapter drops the row and the parcel keeps the stage it had.'
    : FLIGHT_DELAY_NOTICE.test(normalizeStatusWording(wording)) ? 'A delayed flight with an estimated departure, without a movement scan.'
      : FLIGHT_ESTIMATE.test(normalizeStatusWording(wording)) ? 'The day DHLink expects the flight to leave, written after the hand-over to the airline: a forecast, not a movement, so the parcel keeps the stage it had.'
      : CLOCK_ONLY.test(normalizeStatusWording(wording)) ? 'A clock alone in brackets, no wording: it names no step, so the adapter drops the row and the parcel keeps the stage it had.'
      : EMPTY_CHINESE.test(normalizeStatusWording(wording)) ? 'A row with no wording, only the empty label for its Chinese: it names no step, so the adapter drops the row and the parcel keeps the stage it had.'
      : STOCKTAKING.test(normalizeStatusWording(wording)) ? 'A delay while the warehouse counts its stock, not a movement: the parcel keeps the stage it had.'
      : PRE_ADVISED.test(normalizeStatusWording(wording)) ? "The line's record that the parcel was pre-advised to it, written after the warehouse's receipt: it moves nothing, so the parcel keeps the stage it had."
      : dhlinkNotice(wording) ? "USPS's record of the label a US line made, relayed while the parcel is still in China: it moves nothing, so the parcel keeps the stage it had, and the label's town is no place the parcel has been." : undefined),
};
