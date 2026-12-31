/**
 * Asendia event vocabularies → product stage.
 *
 * Two sources, two maps. The registered adapter reads Asendia USA's A1
 * platform through `classifyAsendiaA1Event`; `classifyAsendiaStatus` serves
 * the global-portal probe.
 *
 * A1: Asendia's own scans carry numeric codes (`1`, `2`, `2.1`, …) and are
 * mapped by code. Last-mile partners' scans arrive through the same list with
 * the partner's codes, which differ by partner, so those are mapped by exact
 * wording only where a fixture shows it. Anything else returns null and keeps
 * no event stage, leaving it to the sync's shared wording rules and the
 * unmapped-wording review.
 *
 * Global portal: Asendia's branded portal harmonizes the wording of every partner post into
 * one English vocabulary (`harmonizedEvent`), which is what this map keys on;
 * the numeric `harmonizedCode` is retained as the event's `provider_code` but
 * is not used for mapping, because the same code has been observed with
 * different harmonized wording across subsidiaries.
 *
 * Phrases are compared after lower-casing, stripping diacritics and collapsing
 * everything that is not a letter or a digit. Order matters: return and
 * failure phrases are tested before the delivery ones, so "not delivered" can
 * never match the "delivered" substring. Wording the map does not recognize
 * gets no carrier stage assignment beyond the transit default.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';
import { statusForStage, uspsStage } from '../usps/status.js';

export interface ClassifiedAsendiaStatus {
  status: CarrierStatus;
  stage: Stage;
  /** The code sends the item back to its sender. */
  return_state?: 'under_way';
}

/** Lower-case, unaccent and reduce harmonized wording to letters, digits and single spaces. */
export function comparableText(value: string): string {
  return value
    .toLocaleLowerCase('en-US')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function includesAny(value: string, phrases: string[]): boolean {
  return phrases.some((phrase) => value.includes(phrase));
}

export function classifyAsendiaStatus(description: string): ClassifiedAsendiaStatus {
  const value = comparableText(description);
  if (/\bdelivered to (?:the )?(?:original )?(?:sender|shipper)\b|\breturn delivered\b/.test(value)) return { status: 'exception', stage: 'returned' };
  if (includesAny(value, [
    'return to sender',
    'returned to sender',
    'return initiated',
    'shipment returned',
  ])) return { status: 'exception', stage: 'exception' };
  if (includesAny(value, [
    'delivery exception',
    'damaged',
    'refused',
    'lost',
  ])) return { status: 'exception', stage: 'exception' };
  if (includesAny(value, [
    'delivery failed',
    'failed attempt',
    'unable to deliver',
    'not delivered',
    'undelivered',
    'non livre',
  ])) return { status: 'exception', stage: 'failed_attempt' };
  if (includesAny(value, [
    'delivered',
    'collected by recipient',
    'retrieved by consignee',
    'handed to recipient',
  ])) return { status: 'delivered', stage: 'delivered' };
  if (includesAny(value, [
    'ready for pickup',
    'ready for collection',
    'available for pickup',
    'available at pick up point',
  ])) return { status: 'out_for_delivery', stage: 'ready_for_pickup' };
  if (includesAny(value, [
    'out for delivery',
    'in delivery',
    'with delivery courier',
  ])) return { status: 'out_for_delivery', stage: 'out_for_delivery' };
  if (includesAny(value, [
    'information received',
    'electronic notification received',
    'shipment created',
    'label created',
    'label creation',
    'label printed',
    'pre advised',
    'pre advice',
  ])) return { status: 'pending', stage: 'registered' };
  // The sender's manifest, before Asendia has the parcel, as A1's code 1.2 ("Manifest to Asendia created").
  if (value === 'manifest created') return { status: 'pending', stage: 'registered' };
  // The parcel's intake, as the A1 platform's code CHECKIN reads it.
  if (value === 'check in asendia facility') return { status: 'in_transit', stage: 'accepted' };
  // The delivering carrier moving the parcel between its sites: the whole wording, as "transport" alone says no more.
  if (value === 'transport') return { status: 'in_transit', stage: 'in_transit' };
  if (includesAny(value, [
    'handed to asendia',
    'departed from asendia',
    'departed asendia facility',
    'arrived at destination',
    'in transit',
    'transport to delivery centre',
    'sorting in hub',
    'arrived at delivery centre',
    'delivery delayed',
    'processed at',
    'processed in facility',
    'customs',
  ])) return {
    status: 'in_transit',
    // A customs line the shared rules read as cleared ("Cleared customs") is a step in transit, and so is the portal's
    // "Out customs authorities", the harmonized codes EXPCUSTOUT and IMPCUSTOUT.
    stage: value.includes('customs') && value !== 'out customs authorities' && trackingLanguageStage(description) !== 'in_transit' ? 'customs' : 'in_transit',
  };
  return { status: 'unknown', stage: 'in_transit' };
}

const REGISTERED: ClassifiedAsendiaStatus = { status: 'pending', stage: 'registered' };
const ACCEPTED: ClassifiedAsendiaStatus = { status: 'in_transit', stage: 'accepted' };
const IN_TRANSIT: ClassifiedAsendiaStatus = { status: 'in_transit', stage: 'in_transit' };
const CUSTOMS: ClassifiedAsendiaStatus = { status: 'in_transit', stage: 'customs' };
const OUT_FOR_DELIVERY: ClassifiedAsendiaStatus = { status: 'out_for_delivery', stage: 'out_for_delivery' };
const READY_FOR_PICKUP: ClassifiedAsendiaStatus = { status: 'out_for_delivery', stage: 'ready_for_pickup' };
const FAILED_ATTEMPT: ClassifiedAsendiaStatus = { status: 'exception', stage: 'failed_attempt' };
const EXCEPTION: ClassifiedAsendiaStatus = { status: 'exception', stage: 'exception' };
const RETURNING: ClassifiedAsendiaStatus = { status: 'exception', stage: 'exception', return_state: 'under_way' };
const RETURNED: ClassifiedAsendiaStatus = { status: 'exception', stage: 'returned' };
const DELIVERED: ClassifiedAsendiaStatus = { status: 'delivered', stage: 'delivered' };

/** Asendia taking the parcel in at its facility, its first scan of it. */
export const ASENDIA_PROCESSED: ClassifiedAsendiaStatus = { ...ACCEPTED };

/** Asendia's own A1 scans (eventSource "A1 Imported Data", "A1 Sorted Data", …). */
const A1_CODES: Readonly<Record<string, ClassifiedAsendiaStatus>> = {
  '1': REGISTERED,
  '1.1': REGISTERED,
  '1.2': REGISTERED,
  '2': ASENDIA_PROCESSED,
  '2.1': IN_TRANSIT,
  '2.2': IN_TRANSIT,
  '2.3': IN_TRANSIT,
};

/** Asendia's own linehaul scans keyed in by hand (eventSource "A1 Manual Entry"). */
const MANUAL_CODES: Readonly<Record<string, ClassifiedAsendiaStatus>> = {
  ME3: IN_TRANSIT,
  ME4: IN_TRANSIT,
};

/**
 * Asendia's harmonized codes (eventSource "FullTrack API"). The codes and
 * their categories follow the list at
 * https://gist.github.com/dalehalliwell/84b7b459eb151ccf2d2a24a28eed5fdf;
 * `statuses.json` marks which ones were seen in live A1 replies. Consumer
 * return legs (RET*) and inquiry codes (CLAIM*) are left unmapped.
 */
const HARMONIZED_CODES: Readonly<Record<string, ClassifiedAsendiaStatus>> = {
  ELECNOT: REGISTERED, CREALAB: REGISTERED, PRINTLAB: REGISTERED, POSTLIST: REGISTERED,
  PICKUP: ACCEPTED, ARRSUB: ACCEPTED, CHECKIN: ACCEPTED,
  PROSUB: IN_TRANSIT, FINALAB: IN_TRANSIT, CREADES: IN_TRANSIT, DEPSUB: IN_TRANSIT,
  TRANSP: IN_TRANSIT, ARRHUB: IN_TRANSIT, SORTHUB: IN_TRANSIT, DEPHUB: IN_TRANSIT, TRANSPDEST: IN_TRANSIT,
  ARRDEST: IN_TRANSIT, LEAVHUB: IN_TRANSIT, TRANSPLOC: IN_TRANSIT, INDELIVCENTER: IN_TRANSIT,
  DELIVPLAN: IN_TRANSIT, DELIVDELAY: IN_TRANSIT, DELFAILMOV: IN_TRANSIT, DELFAILFOW: IN_TRANSIT,
  DELFAILPICK: IN_TRANSIT, MISSROUTED: IN_TRANSIT,
  // The customs data sent ahead, after the departure from origin and before the clearance: no customs at work yet.
  CUSTDATASENT: IN_TRANSIT,
  CLEARIN: CUSTOMS, EXPCLEAR: CUSTOMS, EXPCUSTIN: CUSTOMS, IMPCLEAR: CUSTOMS, IMPCUSTIN: CUSTOMS,
  CLEAROUT: IN_TRANSIT, EXPCUSTOUT: IN_TRANSIT, IMPCUSTOUT: IN_TRANSIT,
  CLEARRET: EXCEPTION, EXPCLEARINC: EXCEPTION, IMPCLEARINC: EXCEPTION, EXPCUSTRET: EXCEPTION,
  IMPCUSTRET: EXCEPTION, EXPCANCEL: EXCEPTION, IMPCANCEL: EXCEPTION, INCIDPRO: EXCEPTION,
  PAYCHARG: EXCEPTION, DAMAGINSP: EXCEPTION, ITEMLOST: EXCEPTION, DESTROY: EXCEPTION,
  OUTDELIVCENTER: OUT_FOR_DELIVERY,
  PICKUPREAD: READY_FOR_PICKUP,
  ATTEMPT: FAILED_ATTEMPT, DELIVFAILURE: FAILED_ATTEMPT, DELFAILFORB: EXCEPTION,
  DELFAILINCOR: FAILED_ATTEMPT, DELFAILUNKN: FAILED_ATTEMPT, DELFAILABS: FAILED_ATTEMPT,
  DELIVERY: DELIVERED,
  // The item goes back, for the reason the code gives; DELIVSEND is its delivery to the sender.
  RETURNED: RETURNING, RETURNDEAD: RETURNING, RETURNUNCL: RETURNING, RETURNREFU: RETURNING,
  RETURNFORB: RETURNING, RETURNINC: RETURNING, RETURNUNKN: RETURNING, RETURNABS: RETURNING,
  RETURNMOV: RETURNING, RETURNSEND: RETURNING, DELIVSEND: RETURNED,
};

/** Exact wording of last-mile partner scans seen in A1 replies, compared with `comparableText`. */
const PARTNER_WORDING: Readonly<Record<string, ClassifiedAsendiaStatus>> = {
  delivered: DELIVERED,
  'out for delivery': OUT_FOR_DELIVERY,
  'customs released': IN_TRANSIT,
  // Broadreach's handling on the way: the pallet loaded at Asendia's dispatch and its cross-dock receipt before the
  // customs release.
  'scanned to pallet': IN_TRANSIT,
  'received cross dock': IN_TRANSIT,
  // Asendia UK's Heathrow loading, as a universal provider relays it, between its container and air waybill scans.
  'scanned to vehicle': IN_TRANSIT,
  // USPS before it holds the item: a label, not a scan.
  'pre shipment usps awaiting item': REGISTERED,
  // The airline flew the item to another country and looks for it.
  'airline misroute under investigation with airline': EXCEPTION,
  // Broadreach passing the shipment's data on to the carrier that delivers it, the minute Asendia processes the item:
  // a record of data, not a movement, like that carrier's own receipt of the data.
  'shipment transmitted to carrier': REGISTERED,
  // DAI Post, which delivers cross-border parcels in Australia, New Zealand and Singapore.
  'your parcel is ready for pick up': READY_FOR_PICKUP,
  'it s happening your parcel will be delivered today get ready': OUT_FOR_DELIVERY,
  // USPS's regional facility, then the destination's province and the carrier that delivers there, before its round.
  'arrived at usps regional facility': IN_TRANSIT,
  'processed through usps regional facility': IN_TRANSIT,
  'departed post office': IN_TRANSIT,
  // USPS's acceptance still to come at its exchange office, then the flight's stops, as USPS's own map reads them.
  'shipment received package acceptance pending': IN_TRANSIT,
  arrived: IN_TRANSIT,
  departed: IN_TRANSIT,
  'in transit to next facility': IN_TRANSIT,
  'in transit to next facility arriving on time': IN_TRANSIT,
  'received in destination province': IN_TRANSIT,
  'item received by carrier': IN_TRANSIT,
};

/**
 * The explicit mapping for one A1 event, or null when no map knows it. Codes
 * are read only for Asendia's own sources: partners reuse short codes such as
 * "10" or "B1" for unrelated scans.
 */
export function classifyAsendiaA1Event(
  source: string,
  code: string,
  description: string,
): ClassifiedAsendiaStatus | null {
  const origin = comparableText(source);
  const byCode = /^a1 [a-z ]*data$/.test(origin) ? A1_CODES
    : origin === 'fulltrack api' ? HARMONIZED_CODES
      : origin === 'a1 manual entry' ? MANUAL_CODES
        : null;
  if (byCode) return Object.hasOwn(byCode, code) ? byCode[code]! : null;
  return partnerWording(description) ?? null;
}

// Broadreach's scan of the item into its destination province's receptacle after the customs release ("Scanned to
// receptacle AB", Alberta), and the item on its way to a town in the province ("In transit to Example, BC").
const PROVINCE_RECEPTACLE = /^scanned to receptacle [a-z]{2}$/;
const TO_PROVINCE_TOWN = /^in transit to [a-z][a-z ]{1,40} [a-z]{2}$/;
// Broadreach handing the item to the partner that delivers it under a new number, which the scan names: still on the
// way. The partner and its number come from the shipment's own fields.
const NEW_NUMBER = /^a new tracking number [a-z0-9]{6,40} has been assigned as the package has been transferred to a partner carrier\b/;

function partnerWording(description: string): ClassifiedAsendiaStatus | undefined {
  const wording = comparableText(description);
  if (Object.hasOwn(PARTNER_WORDING, wording)) return PARTNER_WORDING[wording];
  // USPS's other scans in the United States, which name it, as its own map reads them ("USPS in possession of item").
  const usps = /\busps\b/.test(wording) ? uspsStage(description) : null;
  if (usps) return { status: statusForStage(usps), stage: usps };
  return PROVINCE_RECEPTACLE.test(wording) || TO_PROVINCE_TOWN.test(wording) || NEW_NUMBER.test(wording) ? IN_TRANSIT : undefined;
}

/** Asendia's own codes: A1's, its manual entries' and FullTrack's, which no two sources share. */
const OWN_CODES: Readonly<Record<string, ClassifiedAsendiaStatus>> = { ...A1_CODES, ...MANUAL_CODES, ...HARMONIZED_CODES };

/**
 * What the map says about one scan, by its code and wording without the source that tells
 * Asendia's codes from a partner's: a code Asendia's lists hold is Asendia's, as no partner has
 * shown one, and another code is read by the partner's wording, but for the consumer-return
 * (RET) and inquiry (CLAIM) codes FullTrack leaves out. A scan without a code is a partner's
 * wording or the global portal's, and stays open where the two read it differently.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (code) {
      if (Object.hasOwn(OWN_CODES, code)) return OWN_CODES[code]!.stage;
      return /^(?:RET|CLAIM)/.test(code) ? undefined : partnerWording(wording)?.stage;
    }
    const partner = partnerWording(wording)?.stage;
    const portal = classifyAsendiaStatus(wording);
    const portalStage = portal.status === 'unknown' ? undefined : portal.stage;
    return partner && portalStage && partner !== portalStage ? undefined : partner ?? portalStage;
  },
  gaps: [{
    wording: 'it’s happening, your parcel will be delivered today. get ready!',
    note: "DAI Post's delivery round as A1 relays it, or a delivery by the global portal's phrases: the stored scan does not keep which tracker sent it.",
  }],
};
