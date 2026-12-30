/**
 * JD Logistics international operation codes (`operationCode`), as the
 * international feed sends them on each scan, and the domestic tracker's scan
 * states (`state`). Codes not listed here leave the scan to the steps JD relays
 * from a last-mile partner, then to the shared wording rules.
 */
import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const MOVING: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };
// JD's own warehouse holds the goods while it picks and weighs the order.
const IN_WAREHOUSE: ClassifiedStatus = { status: 'in_transit', stage: 'accepted' };

// Waiting in a parcel locker, or at a service point, for the recipient to collect it.
const WAITING: ClassifiedStatus = { status: 'out_for_delivery', stage: 'ready_for_pickup' };

const CODES = new Map<string, ClassifiedStatus>([
  ['COSH', { status: 'pending', stage: 'registered' }],
  ['3041', IN_WAREHOUSE],
  ['3043', IN_WAREHOUSE],
  ['3052', MOVING],
  // Handed to the last-mile partner, whose first scan follows under DMPU.
  ['1060', MOVING],
  // "Awaiting Pickup" between that handover and DMPU's "Cargo has been picked up": the partner is
  // to collect the parcel, not the recipient.
  ['A02', MOVING],
  ['DMPU', MOVING],
  // A line from China: picked up from the shop, then received, weighed and consolidated at
  // JD's warehouse there, which holds it until it departs.
  ['FMPU', { status: 'in_transit', stage: 'accepted' }],
  ['ECWHRC', IN_WAREHOUSE],
  // The same arrival at the warehouse, "Arrived at Warehouse", under another code.
  ['1020', IN_WAREHOUSE],
  ['CXWHRC', IN_WAREHOUSE],
  ['CXWHSP', IN_WAREHOUSE],
  ['CXWHSO', MOVING],
  // A transit warehouse in China, between JD's own and the airport: arrival, departure.
  ['CXTWAW', MOVING],
  ['CXTWDW', MOVING],
  // At the airport: arrival, export customs released, departure; then the port of arrival.
  ['CXCCAP', MOVING],
  ['CXCCOE', MOVING],
  ['CXLHDP', MOVING],
  // A note between the departure from the origin port and the arrival at the destination's: the flight.
  ['1045', MOVING],
  ['CXLHAP', MOVING],
  ['CCL', { status: 'in_transit', stage: 'customs' }],
  // The import declaration handed in after the arrival, hours before CXCCRS.
  ['CXCCDS', { status: 'in_transit', stage: 'customs' }],
  // Clearance completed: the parcel moves on.
  ['CXCCRS', MOVING],
  // The clearance agent collects the cleared parcel and hands it to the last-mile carrier.
  ['CXLHCP', MOVING],
  ['CXLMHL', MOVING],
  ['DMSCR', MOVING],
  // The departure from the last-mile carrier's regional facility, as USPS words it.
  ['DMSCD', MOVING],
  ['SCVS', MOVING],
  // Sent on to a sorting center abroad, then its arrival there.
  ['TVD', MOVING],
  ['TVA', MOVING],
  ['VUVU', MOVING],
  // GOFO's hubs, the line haul between them and its delivery station, relayed under JD's codes.
  ['DMLMLW', MOVING],
  ['DMLMIT', MOVING],
  ['DMAPR', MOVING],
  // GOFO's departure from a hub, after its arrival there under DMLMLW.
  ['DMAPS', MOVING],
  ['DMLMOP', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['DMLMLS', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['DLV', { status: 'delivered', stage: 'delivered' }],
  // The domestic tracker's states, whose Chinese wording the shared rules do not read.
  // A courier is assigned to collect the parcel; the collection follows under 200001.
  ['200034', { status: 'pending', stage: 'registered' }],
  // The collection is passed on to another courier.
  ['200036', { status: 'pending', stage: 'registered' }],
  // That courier could not reach the sender: another time is set, and the parcel is still with the sender.
  ['200053', { status: 'pending', stage: 'registered' }],
  // JD's own warehouse readies an order it ships for a shop: the order goes down to it, its goods are set aside, it is
  // printed, picked, checked and packed. The parcel then leaves the warehouse (10019), minutes before its collection (200001).
  ...['10010', '10014', '10015', '10016', '10017', '10018'].map((code): [string, ClassifiedStatus] => [code, { status: 'pending', stage: 'registered' }]),
  ['10019', MOVING],
  ['200001', { status: 'in_transit', stage: 'accepted' }],
  ['200077', MOVING],
  ['200019', MOVING],
  ['200000', MOVING],
  ['10032', MOVING],
  // Arrived at a sorting center, in the minute it leaves it again under 10054.
  ['200072', MOVING],
  ['10054', MOVING],
  // On board a flight about to take off, after leaving a sorting center.
  ['200073', MOVING],
  // Landed: at the destination airport off the flight, to be sent on by road.
  ['200074', MOVING],
  // Arrived at the delivery station, before the courier's round.
  ['200075', MOVING],
  // A new round agreed with the recipient (已与收件人约定新的派送时间, 待再次派送). It came after the arrival at the delivery
  // station and after a round without a delivery, each time followed by another round the next day.
  ['200003', MOVING],
  ['11000', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['10034', { status: 'delivered', stage: 'delivered' }],
  // "First mile - received at domestic sorting center", in China.
  ['FMRS', MOVING],
]);

// A last-mile partner's step, read by its wording ahead of the code JD relays it under: GOFO's
// label comes under SRRF3P, a code JD has shown with that step alone, and GOFO's loading at a
// hub under DMLMLS, which is otherwise JD's courier out with the parcel. GOFO's arrival at its
// delivery station and its own out-for-delivery follow under DMAPR and DMLMOP.
const RELAYED = new Map<string, ClassifiedStatus>([
  ['shipping label created', { status: 'pending', stage: 'registered' }],
  ['loaded on vehicle', MOVING],
  // The courier left the parcel in a locker, which keeps it for the recipient, and the reminder to collect it.
  ['parcel scanned into locker', WAITING],
  ['locker - first reminder sent', WAITING],
]);

// GOFO's failed round under DMLMEX, its note after it ("Delivery failed Note: …"); the code may carry other exceptions.
const FAILED_ROUND = /^delivery failed\b/;

// "[样本市]包裹清关中": a cross-border parcel clearing customs, under the code of every other move.
const CLEARING = /^\[[^\]]+\]\s*包裹清关中$/u;

// "您的快件已到达【样本服务站】，联系电话：…，请凭取件码及时取件": at the service point that keeps the parcel for its
// recipient, under that same code.
const COLLECT = /请凭取件码/u;

// "您已下单成功，由【样本站】为您服务", "正在为您寻找更合适的快递员": the order placed, and another courier sought to collect the parcel,
// which is still with its sender, under that same code too.
const AWAITING_COLLECTION = /^(?:您已下单成功|正在为您寻找更合适的)/u;

// "打包完成": packed by the shop, minutes to an hour before the collection, under that same code.
const PACKED_BY_SENDER = /^打包完成$/u;

// "收件人地址休假停止办公，预计下次派送时间：…": the round found the recipient's address closed for a holiday, under the code of a
// new round agreed with the recipient.
const CLOSED_FOR_HOLIDAY = /^收件人地址休假停止办公/u;

/**
 * The status and stage for one scan's relayed wording, or its operation code; undefined when unmapped.
 * `sentence` is the whole scan when `wording` leaves out its contacts and what follows them.
 */
export function jdLogisticsStatus(code: string | undefined, wording: string, sentence = wording): ClassifiedStatus | undefined {
  const value = wording.trim().toLowerCase();
  return RELAYED.get(value) ?? (code === 'DMLMEX' && FAILED_ROUND.test(value) ? { status: 'exception', stage: 'failed_attempt' } : undefined)
    ?? (CLOSED_FOR_HOLIDAY.test(value) ? { status: 'exception', stage: 'failed_attempt' } : undefined)
    ?? (code === '200000' && CLEARING.test(value) ? { status: 'in_transit', stage: 'customs' } : undefined)
    ?? (code === '200000' && COLLECT.test(sentence) ? WAITING : undefined)
    ?? (code === '200000' && (AWAITING_COLLECTION.test(value) || PACKED_BY_SENDER.test(value)) ? { status: 'pending', stage: 'registered' } : undefined)
    ?? (code ? CODES.get(code) : undefined);
}

/**
 * What the map says about one scan: the wording JD relays from a last-mile partner, else its
 * operation code. A scan the shared wording rules staged stays open.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => jdLogisticsStatus(code ?? undefined, wording)?.stage,
  gaps: [],
};
