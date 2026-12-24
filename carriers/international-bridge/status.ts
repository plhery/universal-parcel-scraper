import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * MyIB's status names, as its tracking page's translations list them, by their
 * `normalizeStatusWording` form. A scan carries one name and a numeric id the
 * page does not explain, so the name stages it. Names USPS also uses keep the
 * stage USPS's map gives them.
 */
const STAGES: readonly (readonly [Stage, readonly string[]])[] = [
  ['registered', ['ORDERED', 'RECEIVED DATA', 'MERCHANT ORDER RECEIPT NOTIFICATION', 'ORDER INFORMATION RECEIVED',
    'ORDER INFORMATION FINALIZED']],
  // International Bridge, or a partner warehouse working for it, takes the parcel from the seller.
  ['accepted', ['PACKAGE RECEIVED BY IB', 'PICKED UP BY IB', 'DROPPED OFF AT IB FACILITY', 'SHIPMENT ARRIVED FROM VENDOR',
    'CONFIRMED PACKAGE RECEIPT', 'RECEIVED AT PARTNER WAREHOUSE', 'PICKED UP BY SHIPPING PARTNER', 'PICKED UP']],
  // The air waybill's comments are about the consolidation the parcel flies in: a pickup or a
  // pickup notice there is at an airport, not the recipient's. A hand-over to USPS or to a
  // delivering agent moves the parcel on; the agent then delivers it. A delay leaves it moving.
  ['in_transit', ['SHIPPED', 'IN TRANSIT', 'ON ROUTE', 'ARRIVED AT', 'RECEIVED AT WAREHOUSE', 'DEPARTED WAREHOUSE',
    'DEPARTED CHINA WAREHOUSE', 'DEPARTED PARTNER WAREHOUSE', 'FINALIZED FOR EXPORT', 'ARRIVED AT AIRPORT',
    'ACCEPTED BY ORIGIN AIRLINE CARRIER', 'ORIGIN AIRLINE CARRIER DEPARTED/UPLIFT', 'ARRIVED INTO THE US',
    'ACCEPTANCE AT DESTINATION', 'AWB TRACK COMMENT (ON BOARD)', 'AWB TRACK COMMENT (TRANSFERRED)',
    'AWB TRACK COMMENT (PICKED UP)', 'AWB TRACK COMMENT (READY FOR PICK UP)', 'AWB TRACK COMMENT (CLEARED CUSTOMS)',
    'AWB TRACK COMMENT (ORIGIN DELAY)', 'DELAYED IN FLIGHT', 'AWAITING INTERNATIONAL FLIGHT-AIRLINE INSPECTION',
    'WEATHER/NATURAL DISASTER', 'MECHANICAL FAILURE', 'IMPROPER ROUTING [TRUCKING/AIR]', 'SECURITY/REGULATORY [TSA]',
    'TRANSPORTATION DELAY', 'DELIVERY DELAY', 'OTHER DELAY', 'HOLIDAY', 'PROCESSING EXCEPTION REG WEATHER DELAY',
    'DELIVERY EXCEPTION LOCAL WEATHER DELAY',
    'ARRIVED AT INTERNATIONAL SERVICE CENTER', 'INTERNATIONAL DISPATCH READY', 'PROCESSED (REGISTERED MAIL ONLY)',
    'SORTING COMPLETE', 'SORTING/PROCESSING COMPLETE', 'DISPATCHED TO SORT FACILITY', 'DISPATCHED FROM SORT FACILITY',
    'TENDERED TO POSTAL SERVICE', 'TENDERED TO DELIVERY SERVICE PROVIDER', 'IN TRANSIT TO USPS, FROM SHIPPING PARTNER',
    'PICKED UP BY USPS', 'ACCEPTED AT USPS FACILITY', 'ARRIVED AT USPS FACILITY', 'DEPARTED USPS FACILITY',
    'PRIORITY MAIL READY', 'SENT TO LOCAL INVENTORY', 'RECEIVED BY LOCAL UNIT', 'AWAITING DELIVERY', 'FORWARDED',
    'RESENT TO CONSIGNEE', 'DELIVERED TO AGENT FOR FINAL DELIVERY', 'DELIVERED TO POSTAL AGENT',
    'PICKED UP AND PROCESSED BY AGENT', 'ARRIVED AGENT FACILITY', 'DEPARTED AGENT FACILITY']],
  ['customs', ['ARRIVED AT CUSTOMS', 'MANIFESTED TO CUSTOMS']],
  ['out_for_delivery', ['OUT FOR DELIVERY']],
  ['ready_for_pickup', ['AVAILABLE FOR PICKUP', 'HELD AT POST OFFICE']],
  // An address the parcel could not be delivered to ends the round, as a missed delivery does.
  ['failed_attempt', ['ATTEMPTED DELIVERY', 'NOTICE LEFT', 'NO ACCESS', 'BUSINESS CLOSED', 'CUSTOMER UNABLE TO BE REACHED',
    'REDELIVERY SCHEDULED', 'WRONG ADDRESS', 'MOVED', 'UNDELIVERABLE AS ADDRESSED', 'UNDELIVERABLE',
    'UNDELIVERABLE TO RECIPIENT BY AGENT']],
  // The page counts a predicted delivery as one.
  ['delivered', ['DELIVERED', 'DELIVERED TO RECIPIENT BY AGENT', 'PREDICTIVE: DELIVERED', 'ITEM DELIVERED W/O DELIVERY SCAN']],
  // Not mailable is the page's "returned to shipper"; a delivery to the merchant ends the return.
  ['returned', ['NOT MAILABLE', 'DELIVERED BY AGENT TO MERCHANT']],
  ['exception', ['RETURN TO SENDER', 'RETURN RECEIVED AT WAREHOUSE', 'RETURN PACKAGE DEPARTED WAREHOUSE',
    'FAILED AIRLINE INSPECTION - RETURN TO SENDER', 'REFUSED', 'CUSTOMER RECALL',
    'DAMAGED', 'RECEIVED DAMAGED', 'RECEIVED EMPTY', 'DAMAGED CONTAINER: PACKAGES UNDELIVERABLE', 'LOST',
    'DEAD MAIL / DISPOSED BY POST OFFICE', 'DESTROYED AT SELLERS REQUEST', 'FINAL DISPOSITION BY AGENT', 'ALERT',
    'DELIVERY EXCEPTION', 'DELIVERY EXCEPTION ANIMAL INTERFERENCE',
    'AWB TRACK COMMENT (PROBLEM)', 'FAILED AIRLINE INSPECTION', 'FAILED CUSTOMS CLEARANCE', 'FAILED CUSTOMS - CHINA',
    'SEIZED BY CUSTOMS - CHINA', 'SEIZED BY CUSTOMS - USA']],
];

const WORDINGS: ReadonlyMap<string, Stage> = new Map(STAGES.flatMap(([stage, names]) =>
  names.map((name) => [normalizeStatusWording(name), stage] as const)));

const notice = 'A notice, not a scan: it keeps the stage of the scan before it.';
const GAPS: readonly (readonly [string, string])[] = [
  ['ESTIMATED DELIVERY', 'An estimate, not a scan: it keeps the stage of the scan before it.'],
  ['ETA CHANGED', 'A changed estimate, not a scan: it keeps the stage of the scan before it.'],
  ['RESCHEDULED TO NEXT DELIVERY DAY', 'The delivery moves to the next delivery day: a notice, not a scan, so it keeps the stage of the scan before it.'],
  ['REMINDER TO SCHEDULE REDELIVERY', notice],
  ['DELIVERY CONFIRMATION NOTICE SENT', notice],
  ['PACKAGE RETURN NOTICE GENERATED', notice],
  ['REROUTE REQUEST SUBMITTED', 'A request to reroute the parcel, which has not moved yet: it keeps the stage of the scan before it.'],
  ['STOP REQUEST SUBMITTED', 'A request to stop the parcel, which has not moved yet: it keeps the stage of the scan before it.'],
  ['REORDER REQUESTED', "The seller's reorder, which is another parcel: it keeps the stage of the scan before it."],
  ['AWB DATA RECEIVED', "Data for the air waybill the parcel will fly under, not a scan of the parcel: it keeps the stage of the scan before it."],
  ['AWB TRACK COMMENT (PUBLIC NOTE)', "A note on the air waybill, whose wording is the note's: it keeps the stage of the scan before it."],
  ['AWB TRACK COMMENT (COMPLETE)', "The air waybill's record is complete, which says nothing of the parcel: it keeps the stage of the scan before it."],
  ['G-NAVI LOG', 'A log entry of a routing system, not a scan: it keeps the stage of the scan before it.'],
];

/** The stage MyIB's map gives a status name, if it knows it. */
export function myibMappedStage(name: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(name));
}

/** Whether a status name is a return's step at a warehouse, on its way to the merchant, which its words alone do not say. */
export const isMyibReturnStep = (name: string): boolean => /^RETURN (?:RECEIVED AT|PACKAGE DEPARTED) WAREHOUSE$/i.test(name.trim());

/** Whether the map leaves a status name without a stage on purpose. */
export const isMyibGap = (name: string): boolean => GAPS.some(([gap]) => normalizeStatusWording(gap) === normalizeStatusWording(name));

/** A status name's stage from the map, else from the shared rules unless the map leaves it out on purpose. */
export function myibStage(name: string): ClassifiedWording | null {
  const mapped = myibMappedStage(name);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (isMyibGap(name)) return null;
  const worded = classifyWording(name, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : WORDINGS.get(wording)),
  gaps: GAPS.map(([wording, note]) => ({ wording: normalizeStatusWording(wording), note })),
  wholeWording: true,
};
