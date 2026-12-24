/**
 * Helpers shaped for the parcel app this package was extracted from: its parcel view, carrier-name hints for
 * provider results, the clock helpers its sync uses, carrier scan-identity policies, a scan's words without a
 * courier's phone, for the people a parcel is shared with, a stored scan's words as a result would show them now,
 * what a carrier's status map and the wording rules scoped to one carrier say about a scan the app reviews, whether a
 * scan sends the parcel back with a carrier that never says when its sender has it, the template that tells a common
 * scan in every reader's language, whether a forwarder writes a step by its timetable, Swiss Post's status codes that a
 * status-only answer carries as its text, the country a scan's location names, whether a carrier's sender may be a
 * private person, and the tracking link that keeps a typed delivery address. They change with that app and carry no
 * stability promise; the tracking contract is the other entry points.
 */
export * from './core/catalog/parcel.js';
export * from './core/catalog/hints.js';
export * from './core/time/result.js';
export { sameInstantIdentityPolicy, type SameInstantIdentityPolicy, type SameInstantScan } from './core/catalog/eventIdentity.js';
export { universalCarrierHints } from './providers/shared/hints.js';
export { capabilityUrlAddress, capabilityUrlFromAddress, capabilityUrlTakesAddress, type LinkAddress } from './core/catalog/inputs.js';
export { recognitionAskedCarriers } from './core/catalog/recognition.js';
export { senderMayBePrivate } from './core/catalog/senders.js';
export { relayedWordingStage, statusMapAnswer, type ObservedStatus, type StatusMapAnswer } from './core/catalog/statusMaps.js';
export { normalizeStatusWording } from './core/status/statusMap.js';
export { returnState, type ReturnScan, type ReturnState } from './core/status/returnState.js';
export { neverTellsArrival, sentBack } from './core/status/sentBack.js';
export { timetabled } from './core/status/timetable.js';
export { scanTemplate, type ScanTemplate, type TemplatedScan } from './core/status/templates.js';
export { scopedWordingStage, type WordingScope } from './core/status/scoped.js';
export { withoutMinuteCopies, withoutPlacelessCopies } from './core/result/repeats.js';
export { withoutChineseMobiles } from './core/result/phone.js';
export { scanWords } from './core/result/plainWords.js';
export { SWISS_POST_GLOBAL_STATUSES } from './carriers/swiss-post/status.js';
export {
  countryFlag, countryName, trackingLocationCountries, trackingLocationCountry, trackingPlace,
  type PlaceContext, type TrackingPlace, type TrackingScan, type TrackingScanCountry,
} from './places/trackingLocation.js';
