import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// A US partner's facility named by its code: "Parcel received by ABC01.". The map holds it as "Parcel received by ….".
const FACILITY_CODE = /^(parcel received by )[a-z]{2,6}\d{1,3}\.$/;
const key = (wording: string): string => wording.replace(FACILITY_CODE, '$1….');

// The code a row gets when its place is a parcel shop, which the last mile's tracker writes as "Paketshop" in place of a
// town. "Received at local depot" there is the shop taking the parcel in, where it waits for its recipient.
const PARCEL_SHOP = 'PAKETSHOP';
const keyed = (code: string | null, wording: string): string => (code ? `${code}|${wording}` : wording);
const WORDINGS = new Map<string, Stage>(statuses.entries.map((entry) =>
  [keyed('code' in entry ? entry.code ?? null : null, normalizeStatusWording(entry.wording)), entry.stage as Stage]));
// GOFO's delivery, which says where the parcel was left and then how to reach GOFO's support:
// "Delivered, Door/Yard. For delivery issues & tracking support, contact GOFO at …". A reader is shown the first sentence.
const GOFO_DELIVERED = /^delivered, (?!to original sender\b)[^.]{1,60}\.(?: for delivery issues (?:&|and) tracking support, contact gofo\b.*)?$/;
// The delivery naming where the parcel was left: "Delivered. Position: Front Door".
const LEFT_AT = /^delivered\. position: \S[^.]{0,59}$/;
// USPS's delivery, naming where it left the parcel: "Delivered, In/At Mailbox", "Delivered, Parcel Locker". One back at
// its sender ("Delivered, To Original Sender") is no delivery.
const USPS_DELIVERED = /^delivered, (?!to original sender\b)\S[^.,]{0,59}$/;

/**
 * The stage FIRST LINE's map gives a row, by its `normalizeStatusWording` wording: the
 * forwarder's own rows and those of the delivering partners seen on it, such as GOFO's and
 * USPS's. Other partners' rows are left to the shared wording rules.
 */
export function firstLineStage(code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(keyed(code, wording)) ?? WORDINGS.get(key(wording)) ?? (GOFO_DELIVERED.test(wording) || LEFT_AT.test(wording) || USPS_DELIVERED.test(wording) ? 'delivered' : undefined);
}

/** The code of a row at a parcel shop whose stage the place decides, by its place and its `normalizeStatusWording` wording. */
export function firstLineCode(location: string, wording: string): string | null {
  return location.toUpperCase() === PARCEL_SHOP && WORDINGS.has(keyed(PARCEL_SHOP, wording)) ? PARCEL_SHOP : null;
}

// USPS's rows that start the parcel's way back to its sender, whose delivery then ends it.
const RETURN_STARTS: ReadonlySet<string> = new Set(['returned to sender', 'return to sender processed']);

/** Whether a row starts the way back to the sender, by its `normalizeStatusWording` wording. */
export const firstLineStartsReturn = (wording: string): boolean => RETURN_STARTS.has(wording);

export const statusMap: CarrierStatusMap = {
  stage: firstLineStage,
  gaps: [],
  returnTrip: 'After a return this map reads (USPS\'s "Returned to Sender"), the movements are the parcel on its way back to '
    + 'the sender, as the adapter reads them.',
  startsReturn: (_code, wording) => firstLineStartsReturn(wording),
};
