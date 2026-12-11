import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { mailamericasMappedStage } from '../mailamericas/status.js';
import { osmCodeStage } from '../osm-worldwide/status.js';

/**
 * ePost Global's English wording. Its rows carry a code, but rows it relays
 * from the partner that delivers the parcel keep the partner's code, so a code
 * alone names no scan: PostNL's 30 is ePost Global's 30. The map reads the
 * wording: ePost Global's own, then the partners' seen on its parcels. Other
 * partner wording goes to the shared wording rules.
 * OSM Worldwide's codes name it ("OSM04"), so its rows read as OSM's own do,
 * and so do MailAmericas' ("LM-2"): a leg's family, a dash and a number.
 */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['data received', 'registered'],
  // Stamped a minute after the data, every time: the label, not a scan.
  ['shipment in transit to the epost global processing center', 'registered'],
  ['parcel received and processing', 'accepted'],
  ['parcel shipped', 'in_transit'],
  // The handover a minute after shipping, without the service it goes to.
  ['in transit', 'in_transit'],
  // The line haul collecting the parcel at the processing center after the handover to USPS (ShipmentPickup), and
  // its drop-off at USPS's international service center (ShipmentDropoff), before USPS's own scans.
  ['outbound shipment pickup', 'in_transit'],
  ['tendered to postal service', 'in_transit'],
  // USPS's international scans after that drop-off, relayed with USPS's event codes: its international service center
  // (BB), the airline's acceptance and uplift (AP, AT), the departure (AH), the destination's office of exchange (D0,
  // MF), its customs and their release (E0, F0), and the destination post's attempt (H0).
  ['arrived at international service center', 'in_transit'],
  ['accepted by origin airline carrier', 'in_transit'],
  ['origin airline carrier departed/uplift', 'in_transit'],
  ['departed', 'in_transit'],
  ['processed through office of exchange', 'in_transit'],
  ['customs clearance', 'customs'],
  ['customs clearance processing complete', 'in_transit'],
  ['attempted delivery abroad', 'failed_attempt'],
  // DAI Post, for New Zealand: its manifest, then its origin hub and the airline.
  ['customer information manifested', 'registered'],
  ['checked in at origin hub', 'in_transit'],
  ['airline delay', 'in_transit'],
  ['collected from the airline for processing', 'in_transit'],
  // ECMS Express: its export warehouse at the origin, after ePost Global shipped the parcel.
  ['parcel has arrived at export distribution warehouse', 'in_transit'],
  // PostNL, through Spring. Its acceptance comes after ePost Global shipped the parcel.
  ['consignment received at the postnl acceptance centre', 'accepted'],
  ['the item has been manifested and ready to transport', 'in_transit'],
  ['the item is tied to a mawb and ready for shipment', 'in_transit'],
  ['item released by customs', 'in_transit'],
  ['the consignment has arrived in the country of destination', 'in_transit'],
  ['the item has arrived in the country of destination', 'in_transit'],
  ['the item has been processed in the country of destination', 'in_transit'],
  ['the item is at customs', 'customs'],
  ['the item is at the local sorting centre', 'in_transit'],
  ['the item is at the postnl sorting center', 'in_transit'],
  ['the item is being processed by customs', 'customs'],
  ['the item is on transport to the country of destination', 'in_transit'],
  ['the item is out for delivery', 'out_for_delivery'],
  ['the item is processed at the postnl sorting center', 'in_transit'],
  ['the item is received by postnl', 'in_transit'],
  ['the item will be scheduled for a new delivery attempt', 'failed_attempt'],
  // The round's outcome at the door, which PostNL files under its unsuccessful deliveries: the parcel held and the
  // addressee notified, or an address it could not deliver to; then the delivery.
  ['the item is being held, addressee being notified', 'failed_attempt'],
  ['the item could not be delivered due to an incorrect address', 'failed_attempt'],
  ['the item has been delivered successfully', 'delivered'],
  // The destination post's own steps as PostNL relays them, after the arrival in the country: the way to its local
  // sorting centre, its sorting centre's arrival, and its delivery office the evening before the round.
  ['the item is on transport to the local sorting centre', 'in_transit'],
  ['the item has arrived at the sorting center', 'in_transit'],
  ['the item is at the local delivery office', 'in_transit'],
  // La Poste's wording for parcels PostNL brings to France, after they left the United States.
  ['your item has been dropped off by the sender with our postal partner in the country of origin.', 'in_transit'],
  ['your item is ready to be forwarded from its foreign territory. it will be given to the carrier for forwarding.', 'in_transit'],
  // GLS's European network, after the hand-over: a parcel center's arrival and departure, the delivery round and the
  // delivery, as GLS's own maps read them.
  ['the parcel has reached the parcel center.', 'in_transit'],
  ['the parcel has left the parcel center.', 'in_transit'],
  ['the parcel is expected to be delivered during the day.', 'out_for_delivery'],
  ['the parcel has been delivered.', 'delivered'],
  // A customs release under the code CC, between two of GLS's parcel centers after the hand-over: the parcel goes on.
  ['cleared customs', 'in_transit'],
  // Royal Mail's British partner, after the hand-over: its hub, depots and the collection point. Its codes are
  // Intersoft's Intelligent Shipper buckets, which file "Arrived in customs" as misrouted (ISMI).
  ['departed hub', 'in_transit'],
  ['shipment received in depot', 'in_transit'],
  ['arrived in customs', 'customs'],
  ['shipment departed depot', 'in_transit'],
  ['ready for collection', 'ready_for_pickup'],
  // Its delivery, under its bucket DELV.
  ['delivered', 'delivered'],
  // Its customs releasing the parcel in the United Kingdom, after the hub's departure.
  ['customs cleared', 'in_transit'],
  // The delivering partner at the destination: duties the recipient owes, their payment, and a pickup point holding
  // the parcel. Charges due read as customs, as the shared wordings do.
  ['duty &/or tax fees requested', 'customs'],
  ['received payment', 'in_transit'],
  ['the item is available at the pickuppoint', 'ready_for_pickup'],
  // A delivering partner's round, under its own code POFD.
  ['out for delivery', 'out_for_delivery'],
  // Aramex, after the hand-over, under its own codes: its record of the shipment (SH014), data as Aramex's own label
  // reads; its origin facility's receipt (SH411) once the parcel moved; its operations facilities (SH001, SH022); its
  // hold at the destination (SH008); and the parcel sent on from there to its sorting location for remote areas (SH252).
  ['record created.', 'registered'],
  ['shipment received at aramex origin sorting facility', 'in_transit'],
  ['received at operations facility', 'in_transit'],
  ['departed operations facility – in transit', 'in_transit'],
  ['shipment on hold', 'exception'],
  ['shipment forwarded to beyond/remote area sorting location', 'in_transit'],
  // Maersk's parcel network in the Netherlands and Germany, after the hand-over ("In transit to MAERSK tracking #"): its
  // facilities' arrival, processing and departure (72001 to 72004), its line haul (77105, 77106), a round that found
  // nobody at home (77513) and the delivery (77200).
  ['arrived at maersk facility', 'in_transit'],
  ['processing at maersk facility', 'in_transit'],
  ['processed at maersk facility', 'in_transit'],
  ['departed from maersk facility', 'in_transit'],
  ['departed from facility', 'in_transit'],
  ['parcel in-transit', 'in_transit'],
  ['attempted delivery: not at home', 'failed_attempt'],
  ['successfully delivered', 'delivered'],
]);

// The handover a minute after shipping: "In transit to {service} tracking #: {number}".
const HANDED_OVER = /^in transit (?:to|via) \S.* tracking ?#:/;
// A row relayed from OSM Worldwide, under its code.
const OSM_CODE = /^OSM\d{2}$/;
// A row relayed from MailAmericas, under its code: the leg's family and a number.
const MAILAMERICAS_CODE = /^(?:OC|WH|HB|TD|AR|AD|WI|RC|LM|DV|PF|RT)-\d{1,2}$/;
// MailAmericas' label for its leg, relayed when ePost Global ships the parcel to it: data, not a scan.
const MAILAMERICAS_LABEL = 'OC-1';

// ePost Global's own rows: its data, label, processing centers and handover. Every other row is a partner's.
const OWN = new Set(['data received', 'shipment in transit to the epost global processing center', 'parcel received and processing',
  'parcel shipped', 'in transit']);

// The rows ePost Global's processing centers scan, stamped on the center's clock.
const FACILITY_SCANS = new Set(['parcel received and processing', 'parcel shipped']);

/** The stage the map gives a row relayed from OSM Worldwide by its code, else the wording, if it knows it. */
export function epostGlobalScanStage(wording: string, code = ''): Stage | undefined {
  if (code === MAILAMERICAS_LABEL) return undefined;
  const relayed = OSM_CODE.test(code) ? osmCodeStage(code)
    : MAILAMERICAS_CODE.test(code) ? mailamericasMappedStage(code) : undefined;
  if (relayed) return relayed;
  const normalized = normalizeStatusWording(wording);
  return HANDED_OVER.test(normalized) ? 'in_transit' : STAGES.get(normalized);
}

/** A row ePost Global writes itself, not one it relays from the partner. */
export function epostGlobalOwnRow(wording: string): boolean {
  const normalized = normalizeStatusWording(wording);
  return OWN.has(normalized) || HANDED_OVER.test(normalized);
}

/** GLS's European network's clock: its tracking runs on Central European time wherever the depot is. */
export const EPOST_GLOBAL_GLS_ZONE = 'Europe/Berlin';
/** The clock of Royal Mail's British partner, whose feed dates its rows to the minute in no zone. */
export const EPOST_GLOBAL_ROYAL_MAIL_ZONE = 'Europe/London';

// The handover to GLS's European network: "In transit to GLSEU tracking #: …".
const GLS_HANDED_OVER = /^in transit (?:to|via) gls ?eu(?:rope)? tracking ?#:/;
// The handover to a Royal Mail service: "In transit to ROYALMAIL 48 TRACKED tracking #: …", "… to RM48 DDP …".
const ROYAL_MAIL_HANDED_OVER = /^in transit (?:to|via) (?:royal ?mail|rm ?\d{2})\b.* tracking ?#:/;

/**
 * How a universal provider's copy of ePost Global's feed reads a row's clock: undefined for a
 * processing center's scan, which its place dates, or a feed that is not ePost Global's (it has
 * neither the label nor a handover); the partner's zone for a partner's row once ePost Global
 * handed the parcel to GLS's European network or to Royal Mail; null, a wall clock, for any other
 * row, as ePost Global's own tracker keeps it. Its relays of USPS's rows came two hours after
 * USPS's own scans when read on the facility's clock.
 */
export function epostGlobalCopyZone(wording: string, feed: readonly string[]): string | null | undefined {
  const rows = feed.map(normalizeStatusWording);
  if (!rows.some((row) => row === 'shipment in transit to the epost global processing center' || HANDED_OVER.test(row))) return undefined;
  if (epostGlobalOwnRow(wording)) return epostGlobalFacilityScan(wording) ? undefined : null;
  if (rows.some((row) => GLS_HANDED_OVER.test(row))) return EPOST_GLOBAL_GLS_ZONE;
  return rows.some((row) => ROYAL_MAIL_HANDED_OVER.test(row)) ? EPOST_GLOBAL_ROYAL_MAIL_ZONE : null;
}

// Partners' records of data, not scans: each keeps the stage before it and names no place.
const NOTICES: ReadonlyMap<string, string> = new Map([
  // ECMS Express's record of the sender's manifest, relayed minutes after ePost Global's own receipt and hours before
  // the parcel ships, placed at ECMS's station.
  ['electronic manifest received', "ECMS Express's record of the sender's manifest, relayed after ePost Global's receipt: data, not a scan, so it keeps the stage of the row before it and names no place."],
  // USPS's label data, relayed under its code MA after ePost Global handed the parcel to USPS and dated to the day:
  // no step back to the label.
  ['pre-shipment info sent to usps', "USPS's label data, relayed after ePost Global handed the parcel to USPS: data, not a scan, so it keeps the stage of the row before it."],
]);

const LABEL_NOTE = "MailAmericas' label for its leg, relayed when ePost Global ships the parcel to it: data, not a scan, so it keeps the stage of the row before it.";

/** A partner's record that moves nothing: it keeps the stage of the row before it and names no place. */
export function epostGlobalNotice(wording: string, code = ''): boolean {
  return code === MAILAMERICAS_LABEL || NOTICES.has(normalizeStatusWording(wording));
}

/** A scan at one of ePost Global's processing centers. */
export function epostGlobalFacilityScan(wording: string): boolean {
  return FACILITY_SCANS.has(normalizeStatusWording(wording));
}

/**
 * A scan's stage from the map, else from the shared wording rules. Wording
 * neither knows stays without a stage, so it remains visible for review.
 */
export function epostGlobalStage(wording: string, code = ''): ClassifiedWording | null {
  const mapped = epostGlobalScanStage(wording, code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/**
 * Codes are shared with the partners' own, so only OSM Worldwide's, MailAmericas' and the wording are read. A
 * partner's notice keeps the stage before it with its code (USPS's MA, MailAmericas' OC-1) or without one.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => epostGlobalScanStage(wording, code ?? ''),
  gaps: [...[...NOTICES].map(([wording, note]) => ({ wording, note })), { code: MAILAMERICAS_LABEL, note: LABEL_NOTE }],
  gapNote: (code, wording) => (code === MAILAMERICAS_LABEL ? LABEL_NOTE : NOTICES.get(wording)),
};
