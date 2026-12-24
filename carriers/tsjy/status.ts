import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostDestinationStage, chinaPostRelayedStage } from '../china-post/status.js';
import { upsRelayedStage } from '../ups/relay.js';

/**
 * TSJY's own steps in its Kunshan warehouse, written in Chinese. The customer
 * submits a shipping order for goods the warehouse stores; the warehouse picks,
 * packs and dispatches them to the line the order chose.
 */
const OWN: ReadonlyMap<string, Stage> = new Map([
  ['订单已提交，等待系统确认', 'registered'],
  // An order the warehouse entered for goods it holds, waiting to leave.
  ['订单已录入，等待出库', 'accepted'],
  ['仓库开始拣货', 'accepted'],
  ['仓库拣货完成', 'accepted'],
  ['订单打包完成，等待出库', 'accepted'],
  ['订单已出库，开始国际运输', 'in_transit'],
]);

/**
 * 17FEIA's English milestones, which TSJY relays for orders sent on its line,
 * as they read in TSJY's journey. The line's order data comes while TSJY still
 * holds the parcel; once TSJY dispatched it, 17FEIA's receipt and confirmation
 * are the journey going on.
 */
const RELAYED: ReadonlyMap<string, Stage> = new Map([
  ['item information received.', 'accepted'],
  // Another line's order, in Chinese, placed while TSJY still holds the packed parcel, as 17FEIA's order data is.
  ['已下单', 'accepted'],
  // Another line's order data in Chinese, as the platform's other tenants write it, while TSJY still holds the parcel.
  ['货物电子信息已经收到', 'accepted'],
  // That line booking the parcel out of its warehouse, in Chinese, after taking it in there ("已入库").
  ['已出库', 'in_transit'],
  // A line's Shanghai warehouse taking the parcel in after TSJY's dispatch, and its operations centre sending it on.
  ['已入仓', 'in_transit'],
  ['已出库,货物离开操作中心', 'in_transit'],
  // A line's Shanghai operations centre taking the parcel in and finishing with it, before UPS collects it there.
  ['快件到达作业中心', 'in_transit'],
  ['快件操作完成', 'in_transit'],
  // A line's warehouse taking the parcel in after TSJY's dispatch, and sending it on, in Chinese and English.
  ['货物已入库 origin scan', 'in_transit'],
  ['已收到包裹 package received', 'in_transit'],
  ['货物出库 left origin facility.', 'in_transit'],
  // That line's parcel on its way, hours after its warehouse sent it on, in Chinese and English.
  ['你的包裹转运中 your parcel is in transit', 'in_transit'],
  // That line's parcel reaching the port it flies from, days after it was on its way, in Chinese and English.
  ['到达始发口岸 arrived origin hub', 'in_transit'],
  // A line's parcel reaching its port and leaving it, in Chinese alone, with the port's city beside the row.
  ['到达口岸', 'in_transit'],
  ['离开口岸', 'in_transit'],
  // A line's flight leaving, and its first leg landing before the connection, in Chinese and English.
  ['航班起飞 flight departed', 'in_transit'],
  ['一程航班降落 confirm the arrival information of the connecting flight.', 'in_transit'],
  // The connecting flight taking off (二程航班起飞), after that landing.
  ['二程航班起飞 confirm the departure information of the connecting flight.', 'in_transit'],
  // That line handing the parcel back an hour after taking it in, while TSJY's order still reads in transit
  // (运输途中): TSJY has it back and may book it on another line, so the journey is held up, not over.
  ['包裹已退件', 'exception'],
  ['已装柜，预计…开船，预计…到港', 'in_transit'],
  // The ship has sailed, with the estimated day of its arrival at the US port: under way, not arrived.
  ['已开船，预计美国时间…到港', 'in_transit'],
  ['the package is on the way to the facility.', 'in_transit'],
  ['warehouse receipt.', 'in_transit'],
  ['the order has information pending customer confirmation.', 'in_transit'],
  ['order confirmed.', 'in_transit'],
  ['order dispatched from warehouse.', 'in_transit'],
  // FedEx taking the parcel over from TSJY in China, before or after its cut-off time, and sending it on, in Chinese.
  ['已收取', 'in_transit'],
  ['已收取, fedex 截止时间过后收到包裹', 'in_transit'],
  ['已离开 fedex 始发地服务站', 'in_transit'],
  // FedEx's export release, on the way, as YFHEX relays it too.
  ['国际货物放行 - 出口', 'in_transit'],
  // 17FEIA's export declaration under way, a routine step before the flight, not a customs hold.
  ['export declaration in progress.', 'in_transit'],
  ['flight has departed.', 'in_transit'],
  ['flight arrived at transit hub.', 'in_transit'],
  ['flight departed from transit hub.', 'in_transit'],
  // The landing before import customs; the shared rules would read customs.
  ['flight arrived at clearance port.', 'in_transit'],
  // The customs broker's warehouse; the shared rules would read a delivery.
  ['broker picked up shipment and delivered to warehouse.', 'customs'],
  ['customs clearance is in progress.', 'customs'],
  ['customs clearance completed.', 'in_transit'],
  // A line's import clearance under way after its flight landed, in Chinese and English.
  ['货物清关中 clearing customs', 'customs'],
]);

/**
 * A line's estimated departure, written before the flight: 17FEIA's in English, or a take-off day in Chinese
 * ("预计2026/9/29航班起飞"). No scan, so the adapter drops the row.
 */
export const ESTIMATE = /^estimated departure date\b|^预计(?:\d{4}[/.-])?\d{1,2}[/.-]\d{1,2}日?航班起飞$/i;

/** 17FEIA's delayed flight, between the estimate and the take-off: no movement. */
const DELAY = 'flight delayed.';

/** Whether a row is the line's delayed flight, which keeps the stage of the row before it. */
export function isTsjyDelay(wording: string): boolean {
  return normalizeStatusWording(wording) === DELAY;
}

// The container has been loaded, or the ship has sailed, with the estimated days in month.day form.
const DATED: readonly (readonly [RegExp, string])[] = [
  [/^已装柜，预计\d{1,2}\.\d{1,2}开船，预计\d{1,2}\.\d{1,2}到港$/, '已装柜，预计…开船，预计…到港'],
  [/^已开船，预计美国时间\d{1,2}\.\d{1,2}到港$/, '已开船，预计美国时间…到港'],
];

/** The stage TSJY's map gives a row's wording: its own steps, then 17FEIA's milestones. */
export function tsjyMappedStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  return OWN.get(key) ?? RELAYED.get(DATED.find(([shape]) => shape.test(key))?.[1] ?? key);
}

/**
 * A relayed row no table names: China Post's scans in Chinese as China Post's map reads them, its destination
 * post's labels among them ("【美国】安排投递", keyed "…安排投递"), UPS's scans in Chinese as UPS's,
 * else the shared rules. TSJY has dispatched the parcel by the time a later carrier announces or receives it, so those
 * rows, China Post's receipt (中国邮政已收取邮件) and UPS's pickup scan (取件扫描) among them, are the journey going on.
 */
function relayedStage(wording: string): ClassifiedWording | null {
  const partner = chinaPostRelayedStage(wording) ?? chinaPostDestinationStage(wording) ?? upsRelayedStage(wording);
  const worded = partner ? { stage: partner, source: 'carrier_map' as const } : classifyWording(wording, 'pending');
  if (worded.source === 'none') return null;
  return ['pending', 'registered', 'accepted'].includes(worded.stage) ? { stage: 'in_transit', source: 'carrier_map' } : worded;
}

/** A row's stage, or null when nothing reads it. The rows carry no code. */
export function tsjyStage(wording: string): ClassifiedWording | null {
  if (isTsjyDelay(wording)) return null;
  const mapped = tsjyMappedStage(wording);
  return mapped ? { stage: mapped, source: 'carrier_map' } : relayedStage(wording);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code || isTsjyDelay(wording) ? undefined : tsjyMappedStage(wording) ?? relayedStage(wording)?.stage,
  gaps: [{ wording: DELAY, note: 'A delayed flight, not a movement: the parcel keeps the stage it had.' }],
};
