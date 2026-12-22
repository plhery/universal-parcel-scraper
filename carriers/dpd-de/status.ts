import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, statusGapNote, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { classifyBrtStatus } from '../brt/status.js';
import { statusMap as chronopost } from '../chronopost/status.js';
import { GUEST_LABEL_GAPS, statusMap as dpd } from '../dpd/status.js';
import { statusMap as dpdAt } from '../dpd-at/status.js';
import { statusMap as dpdPl } from '../dpd-pl/status.js';
import { isDpdPtNotice, statusMap as dpdPt } from '../dpd-pt/status.js';
import dpdPtStatuses from '../dpd-pt/statuses.json' with { type: 'json' };
import { dpdDeEnglish } from './language.js';

/**
 * The German app's scans carry wording only. The shared classifier misreads several of these,
 * so each is mapped whole; a variable date is recorded as an ellipsis.
 */
export const DPD_DE_APP_SCANS: Readonly<Record<string, Stage>> = {
  'Order information has been transmitted to DPD.': 'registered',
  // The sender booked a collection, which has not happened yet.
  'Pickup ordered for: …': 'registered',
  'Pickup not possible No goods acceptance / goods pickup.': 'registered',
  // The sender's warehouse books the parcel out ("Warenausgang beim Versender"); DPD's own status
  // stays "Order created" until its first scan of the parcel.
  'Goods issue at sender.': 'registered',
  'Parcel handed to DPD': 'accepted',
  'Parcel handed to Pickup parcelshop by consignor.': 'accepted',
  // The sender's drop-off at a Pickup locker.
  'Parcel handed to DPD Pickup station by consignor.': 'accepted',
  'In transit.': 'in_transit',
  'At parcel delivery centre.': 'in_transit',
  'Transfer to DPD Pickup station by DPD driver.': 'in_transit',
  // The driver taking the parcel on to a Pickup shop, which the drop-off at the shop follows.
  'Transfer to Pickup parcelshop by DPD driver.': 'in_transit',
  // After a round that could not deliver, the parcel sent on to a Pickup shop, whose name the row leaves out; the
  // shop's own scan follows.
  'Redirected to the following Pickup parcelshop:': 'in_transit',
  'Out for delivery.': 'out_for_delivery',
  'Unfortunately we have not been able to deliver your parcel.': 'failed_attempt',
  'Back at parcel delivery centre after an unsuccessful delivery attempt.': 'failed_attempt',
  "We're sorry but your parcel couldn't be delivered as arranged.": 'exception',
  'Delivered by driver to DPD Pickup parcelshop/ station.': 'ready_for_pickup',
  // The recipient collected the parcel from a locker or a shop: delivered, as for UPS.
  'Picked up from DPD Pickup station by consignee.': 'delivered',
  'Picked up from Pickup parcelshop by consignee.': 'delivered',
  'Parcel has been left in: mail box': 'delivered',
  'Delivered.': 'delivered',
  // The return's own scans: under way it stays nonterminal, then it reaches the sender.
  'In transit. (Return to sender)': 'exception',
  'At parcel delivery centre. (Return to sender)': 'exception',
  'Out for delivery. (Return to sender)': 'exception',
  'Delivered. (Return to sender)': 'returned',
};

/** The key a scan's wording is mapped under: a booked collection's date becomes an ellipsis, and a failed attempt goes without its reason. */
export const dpdDeScanKey = (wording: string) => wording.replace(/^(Pickup ordered for:) \d{1,2}\.\d{1,2}\.\d{4}$/i, '$1 …')
  .replace(/^(Unfortunately we have not been able to deliver your parcel\.|Back at parcel delivery centre after an unsuccessful delivery attempt\.) \(.+\)$/i, '$1');

/**
 * The app words the first depot's scan as its hubs' scans, the way its progress rail goes from the
 * order data ("Paketinfo an DPD übergeben") straight to "Paket unterwegs". Before any scan moved the
 * parcel it is DPD taking the parcel over, which the guest API calls "Parcel handed to DPD" (ORI in
 * a verified reply) and reads as accepted.
 */
export const DPD_DE_APP_DEPOT_SCAN = 'In transit.';
const HANDED_TO_DPD = 'Parcel handed to DPD';

/** An app scan's stage by its wording's key, oldest first: `previous` is the stage before it, `waited` whether the parcel waited at a shop. */
export function dpdDeAppScanStage(key: string, waited: boolean, previous: Stage | undefined): Stage | undefined {
  if (key === DPD_DE_APP_DEPOT_SCAN && (!previous || previous === 'registered')) return 'accepted';
  // DPD's hand-over after a scan that moved the parcel on, minutes after the driver's pickup from the shop the sender
  // dropped it at: DPD had the parcel already, so it stays on the way.
  if (key === HANDED_TO_DPD && previous && previous !== 'registered' && previous !== 'accepted') return 'in_transit';
  return Object.hasOwn(DPD_DE_APP_SCANS, key) ? DPD_DE_APP_SCANS[key] : dpdDeShopCollectionStage(key, waited, previous);
}

const NOT_COLLECTED = 'The consignee did not collect the parcel.';
const DRIVER_PICKUPS = ['Pick-up from the Pickup parcelshop by DPD driver', 'Pick-up from the DPD Pickup station by DPD driver'];
const SHOP_COLLECTION_NOTE = 'Its stage depends on the scans before it. DPD writes it both when a driver collects a parcel the sender dropped at a Pickup shop and when the recipient left one there uncollected: after the parcel waited at the shop for its recipient it starts the way back.';
// The recipient changed the delivery by phone or online ("Die Daten Ihrer Wunschzustellung wurden übermittelt").
const DELIVERY_CHANGE = 'The data of your delivery specifications has been transmitted';
const DELIVERY_CHANGE_NOTE = 'The recipient moved the delivery to another day, address or Pickup shop by phone or online. The parcel does not move, so it keeps the stage of the scan before it.';
// A delivery day the scan list announces: DPD's estimate, or the day it moved the delivery to. Neither is a scan; the app
// reads the day as the estimate and drops the row.
export const DPD_DE_DAY_ANNOUNCEMENT = /^Your parcel (?:is estimated to be delivered|delivery date has changed, it will be delivered)\b/i;
const DAY_ANNOUNCEMENT_NOTE = "A delivery day DPD announces in the scan list, its estimate or the day it moved the delivery to, as DPD's SPE: not a scan, so the parcel keeps the stage of the scan before it.";
// DPD's ENA recorded without its code.
const DATA_EXCHANGE = 'We are exchanging data internally';
const DATA_EXCHANGE_NOTE = "DPD's ENA without its code: a data exchange inside DPD's systems before the parcel reaches the origin depot, not a scan. The parcel keeps the stage it had.";

/**
 * A Pickup shop's or locker's scans as DPD collects a parcel from it. After the parcel waited
 * at the shop for its recipient they start its way back, under way as the return's
 * own scans are. Otherwise the driver takes on the parcel the sender dropped there,
 * and the shop's note that no recipient collected it moves nothing.
 */
export function dpdDeShopCollectionStage(wording: string, waited: boolean, previous: Stage | undefined): Stage | undefined {
  if (wording === NOT_COLLECTED) return waited ? 'exception' : undefined;
  if (DRIVER_PICKUPS.includes(wording)) return waited ? 'exception' : previous && previous !== 'registered' ? 'in_transit' : 'accepted';
  return undefined;
}

// DPD Portugal's notices on the parcels it delivers, which the German lookup relays with their codes.
const PORTUGUESE_NOTICES = dpdPtStatuses.entries.filter((entry) => isDpdPtNotice(entry.code))
  .map(({ code, wording, note }) => ({ code, wording: normalizeStatusWording(wording), note: `DPD Portugal's notice: ${note}` }));

// DPD Portugal's scans on the parcels it delivers, which the German lookup relays with their codes and wording:
// read by DPD Portugal's map when both match one of its entries.
const PORTUGUESE_SCANS = new Set(dpdPtStatuses.entries.filter((entry) => entry.code && !isDpdPtNotice(entry.code))
  .map(({ code, wording }) => `${code} ${normalizeStatusWording(wording)}`));
const portugueseScanStage = (code: string, wording: string): Stage | undefined =>
  PORTUGUESE_SCANS.has(`${code} ${normalizeStatusWording(wording)}`) ? dpdPt.stage(code, wording) ?? undefined : undefined;

// DPD Austria's scans on the parcels it delivers, which the German lookup takes from DPD Austria's own with myDPD's
// names for their state as codes: read by DPD Austria's map, after DPD's own codes, which keep their reading.
const austrianScanStage = (code: string, wording: string): Stage | undefined => dpdAt.stage(code, wording) ?? undefined;
const AUSTRIAN_GAPS = dpdAt.gaps.map((gap) => ({ ...gap, note: `DPD Austria's scan: ${gap.note}` }));

// DPD Poland's messages to the recipient on the parcels it delivers, which the German lookup relays without a code.
const POLISH_NOTICES = dpdPl.gaps.filter((gap) => gap.code === undefined).map((gap) => ({ ...gap, note: `DPD Poland's notice: ${gap.note}` }));

// Chronopost's scans on the group's parcels it delivers in France, which the German lookup takes from Chronopost's own
// tracker with its codes: read by Chronopost's map last, and its notices to the recipient kept as notices.
const CHRONOPOST_GAPS = chronopost.gaps.filter((gap) => gap.code !== undefined).map((gap) => ({ ...gap, note: `Chronopost's row: ${gap.note}` }));

// DPD's newer English recorded without its code: the sender's drop-off at a Pickup point, after the data exchange and
// before the depot's first scan. A hub's scan of a parcel its automated sorters cannot carry, which DPD then handles by
// hand (https://www.dpd.ie/Shipping/Non-Conveyable-Items), is a sort on the way.
const UNCODED_SCANS: Readonly<Record<string, Stage>> = {
  'Your parcel has been dropped off in the retrieval point': 'accepted',
  'Non Conveyable Scan': 'in_transit',
  'Non Conveyable': 'in_transit',
};

const NORMALIZED_SCANS = new Map(Object.entries({ ...DPD_DE_APP_SCANS, ...UNCODED_SCANS })
  .map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/**
 * What the map says about one scan: the app's scans by their wording, the guest API's by DPD's
 * codes. The guest API's codes left unmapped on purpose stay so; the Swiss page's labels do not
 * apply, since German lookups never read that page. A shop's collections take their stage from
 * the scans before them, so the map leaves them without one. DPD Portugal's scans and notices on a
 * parcel it delivers keep their code and wording, DPD Austria's their state's name, and Chronopost's rows on a
 * parcel it delivers in France their code and wording. A scan worded for a reader of German or French reads as
 * its English (`dpdDeEnglish`).
 */
export const statusMap: CarrierStatusMap = {
  // BRT's leg of a parcel DPD brings from Italy comes in BRT's own labels, without a code, as the adapter reads them.
  // A scan worded for the reader is read as its English.
  stage: (code, wording) => code
    ? dpd.stage(code, dpdDeEnglish(code, wording) ?? wording) ?? portugueseScanStage(code, wording) ?? austrianScanStage(code, wording)
      ?? chronopost.stage(code, wording) ?? undefined
    : NORMALIZED_SCANS.get(dpdDeScanKey(normalizeStatusWording(dpdDeEnglish(null, wording) ?? wording))) ?? classifyBrtStatus(wording)?.stage,
  gaps: [
    ...dpd.gaps.filter(gap => gap.code !== undefined),
    // The guest API's labels for those codes, which the parcel app copies as an undated headline, but the hand-over,
    // which the app also writes as its scan.
    ...GUEST_LABEL_GAPS.filter(gap => gap.wording !== normalizeStatusWording(HANDED_TO_DPD)),
    ...AUSTRIAN_GAPS,
    ...CHRONOPOST_GAPS,
    ...[NOT_COLLECTED, ...DRIVER_PICKUPS].map(wording => ({ wording: normalizeStatusWording(wording), note: SHOP_COLLECTION_NOTE })),
    { wording: normalizeStatusWording(DELIVERY_CHANGE), note: DELIVERY_CHANGE_NOTE },
    { wording: normalizeStatusWording(DATA_EXCHANGE), note: DATA_EXCHANGE_NOTE },
    ...PORTUGUESE_NOTICES,
    ...POLISH_NOTICES,
  ],
  gapNote: (code, wording) => (code === null && DPD_DE_DAY_ANNOUNCEMENT.test(wording) ? DAY_ANNOUNCEMENT_NOTE : undefined),
};

const GUEST_LABELS: ReadonlySet<string> = new Set(GUEST_LABEL_GAPS.map(gap => gap.wording));

/**
 * Whether an app scan is one the map lists as moving nothing, such as the recipient's change to the delivery: the
 * parcel keeps the stage of the scan before it. The guest API's labels move the parcel without a milestone, so they
 * are not such scans.
 */
export const isDpdDeAppNotice = (wording: string): boolean => {
  const key = normalizeStatusWording(dpdDeScanKey(wording));
  return !GUEST_LABELS.has(key) && statusGapNote(statusMap, null, key) !== undefined;
};
