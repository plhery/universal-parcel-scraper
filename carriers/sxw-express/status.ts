import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { jtMexicoKey } from '../gzyl/jt-mexico-rows.js';
import { imileRelayedStage } from '../imile/status.js';
import { INPOST_NOTICE, inpostRelayedStage } from '../inpost/relayed.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

/**
 * The stage SXW Express's map gives a row, by its `normalizeStatusWording` wording: the carrier's
 * own, or the English the adapter shows for it. A row's kind code decides nothing. A row copied from J&T
 * Express Mexico is found with its towns, sites, courier and phone as ellipses. iMile's own, after its centre in
 * 【】, takes the stage iMile's map gives it when no entry lists it, and one copied from InPost in Poland InPost's.
 */
export function sxwStage(_code: string | null, wording: string): Stage | undefined {
  const placed = PLACED.find(([pattern]) => pattern.test(wording));
  return WORDINGS.stage(wording) ?? WORDINGS.stage(jtMexicoKey(wording)) ?? WORDINGS.stage(wording.replace(SITE, '【…】'))
    ?? (placed ? WORDINGS.stage(placed[1]) : undefined) ?? WORDINGS.stage(wording.replace(WAREHOUSES, '[…] '))
    ?? (ARRIVAL_NOTICE.test(wording) || DEPOTS.test(wording) ? 'in_transit' : undefined) ?? imileRelayedStage(wording)
    ?? inpostRelayedStage(wording) ?? undefined;
}

// Rows that name a depot, a branch or a reference, each found by the entry that holds them as an ellipsis or without
// the reference: Packeta's depots and branches, PPL's depot, the delivering carrier's waybill, GOFO's delivery
// with where it left the parcel and its support contact, which the platform can cut short, and the line's processing
// centre before the flight, its place in brackets or after the step ("… (Hong Kong)", "… shipment Hong Kong"),
// InPost's driver's round with the hours it is due between, the origin port's receipt with its flight's schedule, and
// J&T Express Australia's round and delivery with its customer service number.
const PLACED: readonly (readonly [RegExp, string])[] = [
  [/^your parcel is with one of our drivers for delivery \(due between \d{1,2}:\d{2} ?- ?\d{1,2}:\d{2}\)$/,
    'your parcel is with one of our drivers for delivery (due between … - …)'],
  [/^delivered, (?!to original sender\b)[^.]{1,60}\.(?: for delivery issues (?:&|and) tracking support, contact gofo\b.*)?$/,
    'delivered, …. for delivery issues & tracking support, contact gofo at …'],
  // InPost's delivery without its farewell, and with its locker's code.
  [/^delivered\.(?: locker【[^【】]{1,40}】)?$/, 'delivered'],
  // Aramex New Zealand's delivery with the courier's depot, USPS's round with the hour or the window it is expected in, and a
  // last mile's delivery with where it left the parcel.
  [/^your parcel has been delivered by your local courier driver based at [a-z][a-z .'-]{0,40} depot\. any questions\? please contact us\.?$/,
    'your parcel has been delivered by your local courier driver based at … depot. any questions? please contact us'],
  [/^out for delivery, expected delivery by \d{1,2}:\d{2} ?[ap]m$/, 'out for delivery, expected delivery by …'],
  [/^out for delivery, expected delivery between \d{1,2}:\d{2} ?[ap]m and \d{1,2}:\d{2} ?[ap]m$/, 'out for delivery, expected delivery between … and …'],
  // DPD Poland's delivery with the recipient's name masked.
  [/^parcel delivered, recipient: \S.{0,60}$/, 'parcel delivered, recipient: …'],
  [/^delivered\. position: \S.{0,60}$/, 'delivered. position: …'],
  [/^packet has been prepared to be dispatched from .{1,160} to .{1,160}\.$/, 'packet has been prepared to be dispatched from … to ….'],
  [/^packet has been dispatched to branch .{1,160}\.$/, 'packet has been dispatched to branch ….'],
  [/^your parcel has arrived at the depot .{1,160}\. we[’']re now preparing it for delivery\.?$/,
    'your parcel has arrived at the depot …. we’re now preparing it for delivery.'],
  [/^waybill generated for (?=[a-z0-9-]*\d)[a-z0-9]{1,12}(?:-[a-z0-9]{1,12}){0,3}$/, 'waybill generated for'],
  [/^parcel received in processing centre \([a-z][a-z .'-]{1,40}\)$/, 'parcel received in processing centre (…)'],
  [/^the item is ready for shipment [a-z][a-z .'-]{1,40}$/, 'the item is ready for shipment …'],
  // The origin port's warehouse taking the parcel in, with its flight's scheduled departure and arrival at the airports'
  // codes: "Origin port warehouse receive，Flight Schedule ETD【HKG】2026-12-07 10:00:00, ETA【AMS】2026-12-07 17:00:00.".
  [/^origin port warehouse receive，flight schedule etd【[a-z]{3}】\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}, eta【[a-z]{3}】\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.?$/,
    'origin port warehouse receive，flight schedule etd【…】…, eta【…】….'],
  // J&T Express Australia's round with its customer service line, whose number the platform can leave out.
  [/^your parcel is out for delivery\. if you have any questions, please call customer service: ?(?:\d[\d -]*\d)?, thank you for your patience\.?$/,
    'your parcel is out for delivery. if you have any questions, please call customer service: …, thank you for your patience.'],
  [/^your parcel has been delivered\. ?if you have any questions, ?please call customer service: ?(?:\d[\d -]*\d)?\. ?we look forward to serving you again\.?$/,
    'your parcel has been delivered. if you have any questions,please call customer service:…. we look forward to serving you again.'],
  // PostNord's parcel box in Denmark, by its name: "The parcel has arrived at Pakkeboks Example.".
  [/^the parcel has arrived at pakkeboks \S.{0,80}$/, 'the parcel has arrived at pakkeboks ….'],
  // Bring's shop in Denmark, by its name: "The parcel has arrived at Example Shop.". A terminal or depot has an article.
  [/^the parcel has arrived at (?!(?:the|a|an|our|your)\b|.*\b(?:airport|cent(?:er|re)|depot|facility|hub|terminal|warehouse)\b)\S.{0,80}\.$/, 'the parcel has arrived at ….'],
  // DPD Poland's pickup station with its name, and its parcel sent on to another address under a new number.
  [/^the parcel has been placed in the dpd pickup station, pickup point: \S.{0,120}$/,
    'the parcel has been placed in the dpd pickup station, pickup point: …'],
  [/^parcel readdressed according to instructions, new parcel number: [a-z0-9]{8,20}$/,
    'parcel readdressed according to instructions, new parcel number: …'],
  // Early Bird's terminal in Sweden taking the parcel in, by its name: "Your package has arrived at the terminal in Early Bird Example.".
  [/^your package has arrived at the terminal in .{1,80}?\.?$/, 'your package has arrived at the terminal in ….'],
];

// A last-mile partner's site in brackets, as the platform copies iMile's "【iMile … DC Center】Received." or J&T
// Express Malaysia's "Package is arrived to 【…】". The map holds such a row with each site as an ellipsis.
const SITE = /【[^【】]{1,80}】/g;

// Speedaf's warehouse in China, then its line or its own name again, in square brackets before the step: "[Guangzhou
// warehouse] [InternationalLogistics] processing, order has been inbounded". The map holds such a row with the brackets
// as one "[…]".
const WAREHOUSES = /^(?:\[[^[\]]{1,40}\] ?){1,3}(?=processing\b)/;

// The partner's notice that a flight brought the parcel, naming the airports or carriers by their codes:
// "XXX-Notification of arrival from XXX", or the airport's cargo handler. The map holds it as "…-Notification of arrival from …".
const ARRIVAL_NOTICE = /^(?:[a-z0-9]{2,4}-notification of arrival from [a-z0-9]{2,4}|the airport's cargo handler has announced the arrival)$/;

// Aramex New Zealand's line haul between two of its depots, named by town or code: "… in transit between our Auckland and
// HLZ depots.". The map holds it with each depot as an ellipsis.
const DEPOTS = /^your parcel is currently in transit between our [a-z][a-z .'-]{0,40} and [a-z][a-z .'-]{0,40} depots\.?$/;

/** The English the adapter shows for a row the platform words only in Chinese, by its `normalizeStatusWording` wording. */
export const sxwEnglish = (_code: string | null, wording: string): string | undefined => WORDINGS.english(wording);

// A row at a place with no words, only a mark such as ".": it moves nothing.
const WORDLESS = /^[^\p{L}\p{N}]*$/u;
// A copy of InPost's notice of another locker with its words missing: "Locker【…】" is all it holds.
const LOCKER_ALONE = /^locker【[^【】]{1,40}】$/;
// Such a row read as its place alone, "Mainland China, CN" or a town and province in China.
const PLACE_ONLY = /^(?:mainland china|[a-z][a-z .'-]{1,40}, [a-z][a-z .'-]{1,40}), cn$/;

// A row the map lists without a stage, such as the recipient's enquiry lodged with the delivering post: it moves nothing.
const GAPS = statuses.entries.flatMap((entry) => (entry.stage ? [] : [{ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }]));

export const statusMap: CarrierStatusMap = {
  stage: sxwStage, gaps: GAPS,
  gapNote: (_code, wording) => (WORDLESS.test(wording) || PLACE_ONLY.test(wording) || LOCKER_ALONE.test(wording)
    ? 'A row without words: the parcel keeps the stage it had.' : inpostRelayedStage(wording) === null ? INPOST_NOTICE : undefined),
};
