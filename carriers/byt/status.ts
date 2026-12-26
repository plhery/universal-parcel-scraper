import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostLabel, chinaPostRelayedStage } from '../china-post/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = new Map<string, Stage>(statuses.entries.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The rows listed without a stage: notices that move nothing.
const GAPS = statuses.entries.filter((entry) => !entry.stage)
  .map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }));
// The hand-over to another last-mile carrier, which goes on with that carrier's number.
const NEW_VENDOR = /^the warehouse changed the last-mile vendor\b/;
// USPS's notice that the origin post is preparing the item, relayed with USPS's sentence after an arrow.
const ORIGIN_POST_NOTICE = /^origin post is preparing shipment -> /;
// USPS's status relayed with its sentence, which names the facility or office, the day and the time: "Arrived at USPS
// Facility -> Your item arrived at our USPS facility in … on … at …". The status before the arrow takes its own entry.
const USPS_SENTENCE = /^([^>]{1,80}?) -> your item\b/;
// China Post's scans as BYT relays them in English, an office or a town in square brackets where China Post's Chinese
// has 【】: "The email has left the […] and is currently being sent to […]". The map lists them with ellipses within.
const BRACKETED = /\[[^[\]]*\]/g;
// The next carrier's data and its acceptance, naming the country it takes the parcel to, and Sunyou's departure, naming
// the last mile's number: "Acceptance, Sent To …", "Departed Sunyou Facility, Carrier Tracking Number: …".
const SENT_TO = /^(pre-shipment info|acceptance,) sent to \p{L}[\p{L} .'-]{1,40}$/u;
const SUNYOU_DEPARTURE = /^(departed sunyou facility, carrier tracking number: ?)[^\s,;]{6,40}$/;
// The line's warehouse near the airport in the United States, named by its state, town and city: "Your item arrived at US
// IL … warehouse".
const US_WAREHOUSE = /^(your item arrived at us )[a-z]{2} [a-z][a-z .'-]{1,60}( warehouse)$/;
// The day a flight is due to leave or land: "Flight ETD Dec 18.". The map lists it with the day as an ellipsis.
const FLIGHT_DAY = /^(flight et[ad]) [a-z]{3,9} \d{1,2}\.?$/;
const flightDayNote = (wording: string): string | undefined => {
  const listed = FLIGHT_DAY.exec(wording)?.[1];
  return listed && GAPS.find((gap) => gap.wording === `${listed} …`)?.note;
};
const ORIGIN_POST_NOTE = GAPS.find(({ wording }) => wording === 'origin post is preparing shipment')?.note;
const REPEATED = /^(.+?)\s*\(\1\)$/;
// A row that is a waybill alone, the last-mile carrier's (GOFO's "GFUS…", or another's under up to six letters or
// none), written when BYT labels the parcel for it.
const WAYBILL_ROW = /^[a-z]{0,6}\d{10,34}$/;
const WAYBILL_NOTE = 'The last-mile carrier\'s waybill written as a row of its own, which hands the parcel on rather than moving '
  + 'it: the parcel keeps the stage of the scan before it.';

/**
 * The stage BYT's map gives a row, by its `normalizeStatusWording` wording. A row's kind code,
 * when it has one, groups many wordings and decides nothing. China Post's scans, which BYT relays
 * in Chinese for the parcels it posts, are listed by their label without its places in 【】
 * ("邮件到达处理中心【…】"), or read as China Post's own relayed wordings are; in English, with the places in
 * square brackets as ellipses. USPS's status relayed with USPS's sentence after an arrow is read by the status.
 */
export function bytStage(_code: string | null, given: string): Stage | undefined {
  // A wording written again in parentheses, as rows stored before the adapter dropped the copy hold it.
  const wording = REPEATED.exec(given)?.[1] ?? given;
  const status = USPS_SENTENCE.exec(wording)?.[1];
  return WORDINGS.get(wording) ?? (status === undefined ? undefined : WORDINGS.get(status))
    ?? WORDINGS.get(wording.replace(BRACKETED, '[…]').replace(SENT_TO, '$1 sent to …').replace(SUNYOU_DEPARTURE, '$1…').replace(US_WAREHOUSE, '$1…$2')) ?? (NEW_VENDOR.test(wording) ? 'in_transit'
    : (wording.includes('【') ? WORDINGS.get(normalizeStatusWording(chinaPostLabel(wording))) : undefined) ?? chinaPostRelayedStage(wording));
}

export const statusMap: CarrierStatusMap = {
  stage: bytStage,
  gaps: GAPS,
  gapNote: (_code, wording) => (ORIGIN_POST_NOTICE.test(wording) ? ORIGIN_POST_NOTE
    : WAYBILL_ROW.test(wording) ? WAYBILL_NOTE : flightDayNote(wording)),
};
