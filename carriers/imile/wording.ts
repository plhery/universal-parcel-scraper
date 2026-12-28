import type { NamedCourier } from '../../core/result/courier.js';
import { clean } from '../../core/transport/text.js';

// A name iMile opens a scan with, in 【】 and sometimes also in <>: "【<BOG>】 Clearance start.".
const OPENING_NAME = /^【\s*<?([^】<>]*?)>?\s*】\s*/;
// The other names in 【】, and the reasons and dates in <>, which the page shows as typed.
const BRACKETED = /【\s*<?([^】<>]*?)>?\s*】|<([^<>]{1,120})>/g;
// The staff member a hub's handling scan names at its end: "…Trunk UUID ….The Operator is <name>".
const OPERATOR = /\s*\bThe Operator is\b[\s\S]*$/i;
// The bag and the trunk run a hub's handling scan numbers: "Bag/Pallet[B0000001]is offloaded.Trunk UUID FM-….",
// "Offloading finished, Trunk UUID FM-….". They are iMile's own references, the bag's sometimes left empty and the
// run's, when it is all digits, already taken out as a phone number.
const HUB_REFERENCES = /(?<=\bBag\/Pallet)\s*\[[^\]]*\]\s*(?=is\b)|[\s,.，。]*\bTrunk UUID\b(?:\s+[A-Z\d-]+)?/gi;
// The flight booked for the parcel with its planned clocks, alone or after the scan it follows.
const FLIGHT_SCHEDULE = /(?:^|\s*[,，;；]\s*)Flight Schedule ETD\b[\s\S]*$/i;

/** The parcel back at its delivery station after a round that never reached it, as results word iMile's "Back To DS.". */
export const IMILE_AT_STATION = 'Back at the delivery station.';

// The driver's phone after the round out for delivery: "You can contact him by clicking +966 …".
const CONTACT = /\s*You can contact\b[\s\S]*$/i;
// A run of nine or more digits, with spaces, brackets, dots or hyphens
// between them, as phone numbers are written; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().\-/]{0,2}\d){8,}(?![A-Z\d])/gi;

/** A scan's wording without the driver's contact and the phones it names, as the map reads it and two readings are compared. */
export function withoutContacts(wording: string): string {
  return wording.replace(CONTACT, '').replace(PHONE, '');
}

/** A sentence and the phone of the driver's contact after it, or undefined when it gives none. */
export function driverContact(wording: string): { sentence: string; phone: string } | undefined {
  const contact = CONTACT.exec(wording);
  const phone = contact?.[0].match(PHONE)?.[0].trim();
  return phone ? { sentence: wording.slice(0, contact!.index), phone } : undefined;
}

// The driver a station gives the parcel to, in brackets: "Dispatch assigned to DA (DA：<name>, Tel：<phone>)".
const ASSIGNED = /\bDispatch assigned to DA\s*[(（]\s*DA\s*[:：]\s*([^()（）,，]{2,60}?)\s*(?:[,，]\s*Tel\s*[:：]([^()（）]*))?[)）]/i;

/** The driver a scan names as its station gives them the parcel, with their phone when it has one. */
export function assignedDriver(wording: string): NamedCourier | undefined {
  const [, name, contact] = ASSIGNED.exec(wording) ?? [];
  const phone = contact?.match(PHONE)?.[0].trim();
  return name ? { name, ...(phone ? { phone } : {}) } : undefined;
}

/** A receiver type naming where the courier left the parcel rather than who took it. */
export const PLACE_RECEIVER = /^(?:mail ?box|letter ?box|post ?box|parcel (?:box|locker)|locker|(?:front|back|side) ?door|door ?step|porch|garage|reception|front desk)$/i;
/** Of those, a desk whose staff took the parcel: they signed for it. */
export const DESK_RECEIVER = /^(?:reception|front desk)$/i;

/**
 * A scan's wording without iMile's brackets. A name opening the scan is its
 * centre, which its location already shows, or else heads the sentence
 * ("BOG: Clearance start."); the other names, reasons and dates keep their
 * words. A flight booked for the parcel is still to come and is left out, so
 * a row that only books one has no wording. Reading it again changes nothing.
 */
export function imileDisplayWording(wording: string, location: string): string {
  const opening = OPENING_NAME.exec(wording);
  const name = opening?.[1]!.trim() ?? '';
  const said = clean((opening ? wording.slice(opening[0].length) : wording)
    .replace(BRACKETED, (_, inner = '', reason = '') => ` ${String(inner || reason).trim()} `)
    .replace(HUB_REFERENCES, (reference) => (reference.includes('[') ? ' ' : ''))
    .replace(/\s+([,，;；.。])/g, '$1'));
  const rest = said.replace(FLIGHT_SCHEDULE, '');
  if (said && !rest) return '';
  if (!name || name.toLowerCase() === location.trim().toLowerCase()) return rest || name;
  return rest ? `${name}: ${rest}` : name;
}

/** A scan's wording without the staff member a hub's handling scan names: it is not shown to readers. */
export function withoutOperator(wording: string): string {
  return wording.replace(OPERATOR, '');
}

// The depot a sentence names: "Your order has arrived at Exampletown01", "Your order has been shipped from iMile Exampletown DC
// Center.", or the one it opens with, "【iMile Exampletown DC Center】Your order has been received.".
const DEPOT = /^【([^【】]{2,60})】\s*Your order\b|^Your order has (?:arrived at|been shipped from) ([^【】,，]{2,60}?)\.?$/i;
// A depot by its code alone, "DEU D", which names no town.
const DEPOT_CODE = /^[A-Z]{2,4}(?:[ -][A-Z]{1,3}\d{0,2})?$/;

/** The depot iMile's sentence names, for a carrier that relays the sentence without a place; nothing for a depot's code. */
export function imileSentenceDepot(sentence: string): string {
  const [, opening, named] = DEPOT.exec(sentence.trim()) ?? [];
  const depot = (opening ?? named ?? '').trim();
  return DEPOT_CODE.test(depot) ? '' : depot;
}
