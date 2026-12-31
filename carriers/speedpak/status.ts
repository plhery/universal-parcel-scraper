import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const MAP: Readonly<Record<string, ClassifiedStatus>> = {
  'Shipment Data Received': { status: 'pending', stage: 'registered' },
  // A partner's code relayed as it is for the parcel reaching customs, before the import clearance is completed, and the
  // words results give it.
  'ARRIVED_AT_CUSTOMS': { status: 'in_transit', stage: 'customs' },
  'Arrived at customs': { status: 'in_transit', stage: 'customs' },
  'Package Received': { status: 'in_transit', stage: 'accepted' },
  'Arrived at Regional Distribution Center': { status: 'in_transit', stage: 'in_transit' },
  // GOFO's last-mile hub taking the parcel in, relayed in GOFO's words.
  'Arrived at GOFO Regional Hub': { status: 'in_transit', stage: 'in_transit' },
  'Departed from Regional Distribution Center': { status: 'in_transit', stage: 'in_transit' },
  'Export Customs Declaration Completed': { status: 'in_transit', stage: 'in_transit' },
  'Departed from Origin Country': { status: 'in_transit', stage: 'in_transit' },
  'Arrived at Destination Hub': { status: 'in_transit', stage: 'in_transit' },
  'Import Customs Clearance Completed': { status: 'in_transit', stage: 'in_transit' },
  '货物运输中': { status: 'in_transit', stage: 'in_transit' },
  'In transit': { status: 'in_transit', stage: 'in_transit' },
  'Arrival scan': { status: 'in_transit', stage: 'in_transit' },
  // After the landing: the airline's freight station telling the handler the cargo can be collected, and the parcel
  // recovered from the airline, minutes apart and before the import clearance.
  'The freight station has issued a pick-up notice': { status: 'in_transit', stage: 'in_transit' },
  'Your parcel had been recovery from Airline': { status: 'in_transit', stage: 'in_transit' },
  'The freight handler collected the shipment at the airport': { status: 'in_transit', stage: 'in_transit' },
  // After the import clearance: the hand-over to the last-mile carrier, the "courier supplier" (SpeedPAK's 尾程供应商),
  // and the parcel at that carrier's local facility minutes later, before its round.
  'Your package has been handed over to the courier supplier': { status: 'in_transit', stage: 'in_transit' },
  'Delivered to Local Facility': { status: 'in_transit', stage: 'in_transit' },
  // The same hand-over in other words, hours after the destination hub's arrival: to the carrier, not the recipient.
  'Delivered to last mile supplier': { status: 'in_transit', stage: 'in_transit' },
  // FedEx's own scans on the parcels it carries, relayed in its words at its instants.
  'Shipment information sent to FedEx': { status: 'pending', stage: 'registered' },
  'Picked up': { status: 'in_transit', stage: 'accepted' },
  'Arrived at FedEx hub': { status: 'in_transit', stage: 'in_transit' },
  'Departed FedEx hub': { status: 'in_transit', stage: 'in_transit' },
  'At local FedEx facility': { status: 'in_transit', stage: 'in_transit' },
  'Left FedEx origin facility': { status: 'in_transit', stage: 'in_transit' },
  'International shipment release - Import': { status: 'in_transit', stage: 'in_transit' },
  'At destination sort facility': { status: 'in_transit', stage: 'in_transit' },
  'On the way': { status: 'in_transit', stage: 'in_transit' },
  // SwiftX's first hub in the United States, at the second of SwiftX's own scan there, which its map reads the same.
  'Arrived at Origin Hub': { status: 'in_transit', stage: 'in_transit' },
  // Evri's delivery depot, before its round.
  'Processed at Depot': { status: 'in_transit', stage: 'in_transit' },
  'Arrived At The Delivery Company': { status: 'in_transit', stage: 'in_transit' },
  'The item is received by PostNL': { status: 'in_transit', stage: 'in_transit' },
  'The item is at the PostNL sorting center': { status: 'in_transit', stage: 'in_transit' },
  // The destination post's steps in the UPU's English on PostNL's international line: customs' release, the delivery
  // office's receipt, and the item held there after a missed delivery while its addressee is notified to collect it.
  'Item is cleared by customs': { status: 'in_transit', stage: 'in_transit' },
  'Arrival at Delivery Post Office': { status: 'in_transit', stage: 'in_transit' },
  'The item is being held, addressee being notified': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // A destination post's English in capitals: the item waiting at its collection point, and a missed delivery with a
  // notice left in the letterbox, the item kept for the collection period.
  'ITEM ARRIVED AT THE COLLECTION POINT WAITING FOR YOUR COLLECT': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'NOT DELIVERED - TO KEEP DURING THE PRESCRIBED TERM BECAUSE THE ADDRESSEE IS NOT AT HOME LEFT MESSAGE IN THE LETTERBOX': { status: 'exception', stage: 'failed_attempt' },
  // The same post's round that could not deliver to an incomplete address; its irregularity scan follows an hour later.
  'NOT DELIVERED - ADDRESS INCOMPLETE': { status: 'exception', stage: 'failed_attempt' },
  // Its round that found the addressee absent or their office closed, before the next working day's.
  "FURTHER DELIVERY ATTEMPT NEXT BUSINESS DAY - ADDRESSEE NOT AT ADDRESS INDICATED; ADDRESSEE'S OFFICE CLOSED": { status: 'exception', stage: 'failed_attempt' },
  // The parcel waiting at the destination post's counter.
  'Ready for pickup': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'Out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // UniUni's round and delivery on a parcel to Canada, relayed in its words.
  'the shipment is out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'the shipment was delivered to the recipient': { status: 'delivered', stage: 'delivered' },
  // A destination post's round, as Landmark Global reads the same words.
  'ITEM IN DELIVERY': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // The depot passing the parcel to its courier, before the round, as on Landmark Global's lines.
  'Out For Delivery To Courier': { status: 'in_transit', stage: 'in_transit' },
  // SpeedX's last-mile wording, relayed without its Chinese label.
  'Attempted Delivery: No access': { status: 'exception', stage: 'failed_attempt' },
  // PF Logistics' driver has the parcel on board, relayed in quotes under the label 尝试派送.
  '"Onboard ready for delivery"': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  // A hold on the shipment, with no reason given and nothing saying it moves on.
  'Shipment is on hold': { status: 'exception', stage: 'exception' },
  // The round failed for a reason the last-mile carrier does not give; another one follows.
  'DELIVERY_EXCEPTION': { status: 'exception', stage: 'exception' },
  // DHL Express's hold until the recipient pays the duties or fees, customs at work as on DHL Express's own tracker.
  'On hold awaiting for payment of shipment related fees': { status: 'in_transit', stage: 'customs' },
};

const MOVING: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };

/**
 * SpeedPAK's own Chinese label for each scan (`eventDescCn`). It stays in
 * SpeedPAK's vocabulary when the English text is a last-mile carrier's
 * wording, so it classifies the scans the English map does not know.
 */
const LABELS: Readonly<Record<string, ClassifiedStatus>> = {
  订单接受: { status: 'pending', stage: 'registered' },
  订单已创建: { status: 'pending', stage: 'registered' },
  包裹已揽收: { status: 'in_transit', stage: 'accepted' },
  '大包收货确认(A-SCAN)': { status: 'in_transit', stage: 'accepted' },
  进入集货中心: MOVING,
  离开集货中心: MOVING,
  进入分拣中心: MOVING,
  到达分拣中心: MOVING,
  离开分拣中心: MOVING,
  出口国报关完成: MOVING,
  始发地出发: MOVING,
  航班起飞: MOVING,
  航班到达: MOVING,
  目的地到港: MOVING,
  干线运输到达: MOVING,
  进口国清关完成: MOVING,
  进口清关完成: MOVING,
  货物运输中: MOVING,
  到达站点: MOVING,
  离开站点: MOVING,
  站点扫描: MOVING,
  尾程转运中: MOVING,
  离开分拨站点: MOVING,
  目的国小包收货确认: MOVING,
  开始派送: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  等待自提: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  其他异常: { status: 'exception', stage: 'exception' },
  派送完成: { status: 'delivered', stage: 'delivered' },
  // The labels it gives DHL Express's scans on the parcels DHL carries all the way.
  已取件: { status: 'in_transit', stage: 'accepted' },
  尾程供应商信息: MOVING,
  服务站已处理: MOVING,
  到达操作中心: MOVING,
  离开操作中心: MOVING,
  清关放行: MOVING,
  到达配送中心: MOVING,
  由递送快递员携带: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  无人在家: { status: 'exception', stage: 'failed_attempt' },
  等待收货人取货: { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  '暂停/扣留等待付款': { status: 'in_transit', stage: 'customs' },
};

const DELIVERED = /^Delivered(?:$|\. \()/;

/** SpeedPAK's Chinese wordings that can come as the English one too, in English. */
const ENGLISH: Readonly<Record<string, string>> = { 货物运输中: 'In transit' };

/** The English shown for a wording SpeedPAK sends in Chinese, or undefined. */
export const speedpakEnglish = (wording: string): string | undefined => (Object.hasOwn(ENGLISH, wording) ? ENGLISH[wording] : undefined);

/**
 * The line naming the last-mile carrier and its reference, in English or
 * Chinese, with a full- or half-width colon. SpeedPAK files it under
 * 同步尾程供应商, its record of the carrier chosen for the last mile, made at
 * the second of a scan in the origin country days before the hand-over.
 */
export const HANDOFF = /^(?:LM Carrier|尾程供应商)\s*[:：]\s*\[([^\]]+)\]\s*,\s*(?:LM tracking No[.．]?|尾程跟踪号)\s*[:：]\s*\[([A-Z0-9]{4,40})\]$/;

/** The hand-off line without its reference, which the result gives as the hand-off, and as shown. */
const HANDOFF_BARE = /^(?:LM Carrier|尾程供应商)\s*[:：]\s*\[([^\]]+)\]$/;
const HANDOFF_SHOWN = /^Delivery carrier: \S.*$/;
const REFERENCE = /\s*,\s*(?:LM tracking No[.．]?|尾程跟踪号)\s*[:：]\s*\[[A-Z0-9]{4,40}\]$/;

/** A hand-off line without its reference; any other wording as it is. */
export const withoutHandoffReference = (wording: string): string => (HANDOFF.test(wording) ? wording.replace(REFERENCE, '') : wording);

/** A hand-off line in plain words, the carrier it names after them; any other wording as it is. */
export const shownHandoff = (wording: string): string => {
  const name = HANDOFF_BARE.exec(withoutHandoffReference(wording))?.[1]?.trim();
  return name ? `Delivery carrier: ${name}` : wording;
};

/** SpeedPAK's label for its record of the last-mile carrier. */
const NOTICE_LABEL = '同步尾程供应商';

/** Whether a scan is SpeedPAK's record of the last-mile carrier: a notice that keeps the stage of the scan before it. */
export const speedpakNotice = (wording: string, label = ''): boolean => HANDOFF.test(wording) || HANDOFF_BARE.test(wording) || HANDOFF_SHOWN.test(wording) || label === NOTICE_LABEL;

export function speedpakStatus(wording: string): ClassifiedStatus | null {
  if (DELIVERED.test(wording)) return { status: 'delivered', stage: 'delivered' };
  if (speedpakNotice(wording)) return null;
  return Object.hasOwn(MAP, wording) ? MAP[wording]! : null;
}

/** The English wording's status, else the Chinese label's; none for a notice. */
export function speedpakScanStatus(wording: string, label: string): ClassifiedStatus | null {
  if (speedpakNotice(wording, label)) return null;
  return speedpakStatus(wording) ?? (Object.hasOwn(LABELS, label) ? LABELS[label]! : null);
}

const STAGE_BY_WORDING = new Map<string, Stage>(Object.entries(MAP).map(([wording, { stage }]) => [normalizeStatusWording(wording), stage]));
const DELIVERED_WORDING = new RegExp(DELIVERED.source, 'i');
const HANDOFF_WORDING = new RegExp(`${HANDOFF.source}|${HANDOFF_BARE.source}|${HANDOFF_SHOWN.source}`, 'i');

/**
 * What the map says about one scan by its English wording, the only key a scan
 * keeps: it has no code, and SpeedPAK's Chinese label, which stages the scans
 * whose English wording is a last-mile carrier's, is not stored with it.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (code) return undefined;
    if (DELIVERED_WORDING.test(wording)) return 'delivered';
    if (HANDOFF_WORDING.test(wording)) return undefined;
    return STAGE_BY_WORDING.get(wording);
  },
  gaps: [],
  gapNote: (code, wording) => (!code && HANDOFF_WORDING.test(wording)
    ? "SpeedPAK's record of the last-mile carrier, made at the second of a scan in the origin country days before the hand-over: not a scan, so it keeps the stage of the scan before it."
    : undefined),
};
