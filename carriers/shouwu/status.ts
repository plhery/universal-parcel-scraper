import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { SUB_STAGES } from '../../providers/seventeentrack/status.js';
import { withoutPartnerLink } from '../dhl/identity.js';
import { imileLabelledStage, imileRelayedReturn, imileRelayedStage } from '../imile/status.js';
import { yweRelayedStage } from '../ywe/status.js';
import { withoutLabelAfter } from './place.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string | null }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * Shouwu's tracker gives a parcel's status as one of four codes
 * (`traceStatus`), which its page labels, and its scans as wording without
 * codes. A code's wording is the page's label for it, not a scan's; scan
 * wording recorded without a code is the map's, and the rest falls to the
 * shared wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const LABELS: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => entry.code && entry.wording)
  .map((entry) => [entry.code!, entry.wording!]));
// Some lines close the same wording with a full stop ("Hand over to airline."), others not ("Parcel departed from
// Facility"): the map compares scan wording without it.
const CLOSING_STOP = /(?<!\.)\.$/;
const unstopped = (wording: string): string => wording.replace(CLOSING_STOP, '');
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [unstopped(normalizeStatusWording(entry.wording!)), entry.stage as Stage]));

/**
 * The flight booked for the parcel, before it flies: "Estimated time of take-off", "Scheduled flights", or
 * Shouwu's own "预计23号的航班", and "二程预计27号的航班" for the second leg, naming the flight's day, or its month and day
 * with a note that the actual take-off counts ("预计12-19号的航班，具体以实际起飞为准"). A
 * forecast, not a movement, so it keeps the stage of the scan before it.
 */
const FLIGHT_BOOKED = /^estimated time of take-off$|^scheduled flights$|^(?:二程)?预计(?:\d{1,2}[-月])?\d{1,2}号的航班(?:[，,]具体以实际起飞为准)?$/;

/**
 * The rows one agent of Shouwu's sets to a timer for the destination, from the clearance to the delivery, in words no
 * other line uses. None is a scan (`scheduledAbroad` in parser.ts).
 */
const TIMER_ROWS = new Set(['completed the customs clearance process at destination', 'During transportation', 'During delivery',
  'Shipment delivered to customer'].map(normalizeStatusWording));

/** Whether a row is one of the timer's, whose words alone tell it. */
export const shouwuTimerRow = (wording: string): boolean => TIMER_ROWS.has(normalizeStatusWording(wording));

/** Whether a scan is the flight booked for the parcel, a notice on the stage of the scan before it. */
export const isShouwuFlightBooked = (wording: string): boolean => FLIGHT_BOOKED.test(normalizeStatusWording(wording));

/**
 * The flight's planned departure or landing, naming the day with the ordinal Shouwu gives every day: "Scheduled
 * departure time of the flight: December 12st", "Estimated time of arrival of the flight December 14st", or as a date, "Estimated
 * departure time 2026-12-11". A forecast, not a movement, so it keeps the stage of the scan before it.
 */
const ARRIVAL_FORECAST = /^(?:(?:estimated time of arrival|scheduled departure time) of the flight:? (?:[a-z]{3,9} \d{1,2}(?:st|nd|rd|th)?|…)|estimated departure time (?:\d{4}-\d{2}-\d{2}|…))$/;

/**
 * The ship a sea line books for the parcel, with its planned departure and arrival, written before the export clearance:
 * "Vessel and Voyage：EXAMPLE 001E ETD:2026/12/09 ETA:2026/12/20". A forecast, not a movement, so it keeps the stage of
 * the scan before it.
 */
const VESSEL_BOOKED = /^vessel and voyage[:：] ?(?:[a-z0-9][a-z0-9 .-]{0,40}|…) etd: ?(?:\d{4}\/\d{1,2}\/\d{1,2}|…) eta: ?(?:\d{4}\/\d{1,2}\/\d{1,2}|…)$/;
/** Whether a scan is a forecast for the parcel's flight or ship, booked or landing, a notice on the stage of the scan before it. */
export const isShouwuFlightForecast = (wording: string): boolean => {
  const normalized = normalizeStatusWording(wording);
  return FLIGHT_BOOKED.test(normalized) || ARRIVAL_FORECAST.test(normalized) || VESSEL_BOOKED.test(normalized);
};

// DHL's note that the recipient booked a delivery day, naming the day: "The preferred day delivery on 01.02.2026 was
// ordered by Recipient..". A wish, not a movement.
const PREFERRED_DAY = /^the preferred day delivery on (?:\d{2}\.\d{2}\.\d{4}|…) was ordered by recipient\.{0,2}$/;

/**
 * Rows whose wording carries a variable part: Shouwu's own that name a batch, "1013C，申报过港中"
 * for a batch declared for the road to Hong Kong, and the last mile's return with its reason.
 */
const PATTERNS: readonly [RegExp, Stage][] = [
  [/^[a-z0-9]{1,12}[，,] ?申报过港中$/, 'in_transit'],
  // The line's hand-over to the airport its flight leaves from, named in Chinese: "货件转运-交…机场".
  [/^货件转运[-－—] ?交\p{Script=Han}{1,10}机场$/u, 'in_transit'],
  // The release from the inspection at the mainland and Hong Kong border, with the flight booked again for the day
  // it names: "中港查验放行 重新安排1月2日航班".
  [/^中港查验放行(?:[，, ] ?重新安排(?:\d{1,2}|…)月(?:\d{1,2}|…)日航班)?$/, 'in_transit'],
  // The line repeats the milestone before a pipe and appends information about the same scan.
  [/^goods leaving the operation center \| (?:the outbound scan at the operation center is complete|the shipment has been loaded onto the transport vehicle)\.?$/, 'in_transit'],
  [/^shipment started the customs clearance process at origin \| (?:export declaration data has been prepared|the export declaration has been submitted|origin customs has accepted the declaration)\.?$/, 'in_transit'],
  // The origin's exchange office taking the parcel in and sorting it, before the operation centre's departure.
  [/^shipment arrived at a carrier facility \| (?:the parcel is on the exchange office intake line|the initial sorting scan at the exchange office is complete)\.?$/, 'in_transit'],
  [/^(?:the shipment has been loaded onto the delivery vehicle|shipment is out for delivery) \| (?:delivery to the recipient address is in progress|the courier has the shipment for delivery|the courier is heading to the delivery address|the delivery round is still open|the out-for-delivery scan is on record|the parcel is still out with the courier|the shipment has not been signed for|the shipment is on the delivery route)\.?$/, 'out_for_delivery'],
  // USPS's status title can be followed by its free-text description with the time and place.
  [/^(?:[a-z][a-z .'-]{1,40}, [a-z]{2} \d{5}, )?delivered, front door\/porch -> your item was delivered at the front door or porch\b/, 'delivered'],
  [/^delivered, in\/at mailbox -> your item was delivered in or at the mailbox\b/, 'delivered'],
  [/^on the way,? in transit, arriving on time -> your package is moving within the usps network\b/, 'in_transit'],
  [/^on the way, departed usps facility -> your item departed our usps facility\b/, 'in_transit'],
  [/^on the way, arrived at usps facility -> your item arrived at our (?:usps|[a-z][a-z .&'-]{1,60} (?:origin|destination)) facility\b/, 'in_transit'],
  // USPS's round with the hour or the window it expects to deliver in: "Out for Delivery, Expected Delivery by 9:00pm",
  // "Out for Delivery, Expected Delivery Between 9:00am and 1:00pm". The window can be cut off after "Between".
  [/^out for delivery, expected delivery (?:by \d{1,2}:\d{2} ?[ap]m|between(?: \d{1,2}:\d{2} ?[ap]m and \d{1,2}:\d{2} ?[ap]m)?)$/, 'out_for_delivery'],
  // The partner's sort and departure in China after its collection, naming the facility's town.
  [/^arrived at sort facility [a-z][a-z .-]{1,60}$/, 'in_transit'],
  [/^departed facility in [a-z][a-z .-]{1,60}$/, 'in_transit'],
  // WanbExpress's sorting centre in China, named by its town, taking the parcel in after its collection, sorting it and
  // sending it on: "Parcel departure in Shenzhen Sorting Centre.".
  [/^parcel (?:received at|processed at|departure in) (?:(?:[a-z]{2,20}|…) )?sorting centre\.?$/, 'in_transit'],
  // The partner's hub in China named by a two-letter code ("Arrived at XX CENTER"), and a terminal abroad by its number.
  [/^arrived at [a-z]{2} center$/, 'in_transit'],
  [/^the package has arrived at terminal \(t\d{1,2}\)\.?$/, 'in_transit'],
  // The flight's actual departure and its arrival, naming the day with the ordinal Shouwu gives every day ("Actual
  // departure date of the flight December 13st", "Flight arrival December 14st").
  [/^actual departure date of the flight (?:[a-z]{3,9} \d{1,2}(?:st|nd|rd|th)?|…)$/, 'in_transit'],
  // The onward leg from a facility abroad, with its Chinese label after it, which arrives garbled.
  [/^shipment onforwarded by delivery facility/, 'in_transit'],
  [/^flight arrival (?:[a-z]{3,9} \d{1,2}(?:st|nd|rd|th)?|…)$/, 'in_transit'],
  // The parcel at the airport a line names before its flight ("Arrived at … Airport").
  [/^arrived at [a-z][a-z-]{1,30}(?: [a-z][a-z-]{1,30}){0,2} airport$/, 'in_transit'],
  // The airline receiving the parcel at the airport it names: "Received by Carrier SHENZHEN AIRPORT".
  [/^received by carrier [a-z][a-z-]{1,30}(?: [a-z][a-z-]{1,30}){0,2} airport$/, 'in_transit'],
  // A last mile's delivery in person, with who took the parcel in brackets and the last mile's note after it.
  [/^package delivered, ?in person\b/, 'delivered'],
  // A last mile's delivery to the letterbox, followed by its delivery note and its contact details.
  [/^delivered by mailbox(?:, |$)/, 'delivered'],
  // GOFO's delivery with where it left the parcel, followed by its support line and phone number, which a reader is not
  // shown: "Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at …".
  [/^delivered, (?!to original sender\b)[^.]{1,60}\.(?: for delivery issues (?:&|and) tracking support, contact gofo\b.*)?$/, 'delivered'],
  // SpeedX's delivery with where it left the parcel: "Delivered. Position: Lobby".
  [/^delivered\. position: \S.{0,60}$/, 'delivered'],
  // A last mile's delivery with where it left the parcel in brackets, and its receipt naming its depot's code.
  [/^parcel has been delivered\.\s*\([^)]{1,60}\)$/, 'delivered'],
  [/^parcel received (?:by )?in [a-z0-9]{2,12}$/, 'in_transit'],
  // iMile's depot receiving the parcel after the flight, its name before iMile's step, or not, and again in 【】 before iMile's
  // sentence: "Example DC Center,Received,【Example DC Center】Your order has been received.".
  [/^(?:[^,【】]{1,60},)?received,【[^【】]{1,60}】your order has been received\.?$/, 'in_transit'],
  // The line into Mexico's depots in the same shape with a Chinese sentence, after the clearance: one receiving the parcel
  // ("HQ-MEX.DS,【HQ-MEX.DS】已收到货物。"), a centre's arrival ("Mexico Center,【Mexico Center】已到达。") and its
  // dispatch to the hub it names ("Mexico Center,【Mexico Center】包裹已发往【Example.HUB】。").
  [/^[^,【】]{1,60},【[^【】]{1,60}】(?:已收到货物|已到达|包裹已发往【[^【】]{1,60}】)。?$/, 'in_transit'],
  // The last mile's bare arrival at a depot and departure from it ("到达【Example】", "离开【Example】"), named or not.
  [/^(?:到达|离开)(?:【[^【】]{1,60}】)?。?$/, 'in_transit'],
  // Then its last mile at the depot: the delivery task given to a courier, which only books the round, the round at
  // the same minute ("包裹正在派送中") and the signed delivery with how the goods were paid for ("签收成功 货款支付方式<预付>").
  [/^[^,【】]{1,60},【[^【】]{1,60}】派送任务已分配给派件员。?$/, 'in_transit'],
  [/^[^,【】]{1,60},【[^【】]{1,60}】包裹正在派送中。?$/, 'out_for_delivery'],
  [/^[^,【】]{1,60},【[^【】]{1,60}】签收成功(?: ?货款支付方式<[^<>]{1,12}>)?。?$/, 'delivered'],
  // A last mile in France naming its town, the milestone and a sentence for it ("Mions, Sorting Center Inbound, Your
  // shipment has arrived at sorting center"); its delivery opens with Shouwu's 签收. The line into Mexico gives the
  // town and the sentence alone ("Example,Your shipment has arrived at sorting center"). The sorting between the
  // centre's inbound and outbound rows, and the delivery carrier accepting the parcel from the sorting center, move it
  // on: in transit.
  [/^[^,]{1,60},(?: sorting center inbound,)? ?your shipment has arrived at sorting center$/, 'in_transit'],
  [/^[^,]{1,60},(?: sorting center sorting,)? ?your shipment is in process at sorting center$/, 'in_transit'],
  [/^[^,]{1,60},(?: sorting center outbound,)? ?your shipment has been processed at sorting center\b.*$/, 'in_transit'],
  [/^[^,]{1,60},(?: delivery carrier accepted,)? ?your shipment has been accepted by delivery carrier$/, 'in_transit'],
  // Its last mile's station in the town or state it names taking the parcel in, before the round.
  [/^[^,]{1,60}, ?your shipment has arrived at last mile station$/, 'in_transit'],
  [/^[^,]{1,60},(?: out for delivery,)? ?your shipment is out for delivery$/, 'out_for_delivery'],
  [/^(?:签收,)?[^,]{1,60},(?: delivery successful,)? ?your shipment has been delivered successfully$/, 'delivered'],
  // The Italian last mile's return of a parcel it could not deliver, whatever the reason it names:
  // on its way back, not yet with the sender.
  [/^back to sender for reason: \S/, 'exception'],
  // Its attempt that found no one or could not deliver, whatever the reason it names: tried again.
  [/^failed delivery for reason: \S/, 'failed_attempt'],
  // SwiftX's round in the United States that could not deliver, its note with the reason and its support line after it.
  [/^delivery failed note: \S/, 'failed_attempt'],
  // DHL's parcel on its way to the outlet that keeps it after a failed attempt, naming the outlet:
  // the card the recipient got says when it can be picked up, so it is not there yet.
  [/^the shipment is being brought to \[[^\]]{1,120}\]\. ?the earliest time when it can be picked up can be found on the notification card\.?$/, 'in_transit'],
];

// 17TRACK's sub-status names, which Shouwu gives as a scan's wording on a line it reads from 17TRACK
// ("InTransit_CustomsReleased"): they mean what 17TRACK's sub-statuses mean.
const SUB_STATUS_NAMES: ReadonlyMap<string, Stage> = new Map(Object.entries(SUB_STAGES)
  .map(([name, stage]) => [name.toLowerCase(), stage]));

// FedEx can relay these scans with the depot's place and ZIP before the wording.
const FEDEX_PLACE = /^[a-z][a-z .'-]{1,60}, [a-z]{2}, us, \d{5}(?:-\d{4})?, (picked up|arrived at fedex location|departed fedex location)$/;
// USPS's rows as earlier releases showed them, their place before the wording: a facility named by its town and state
// ("sample town mi distribution center, arrived at usps facility") or a post office's town, state and ZIP code.
const USPS_PLACE = /^[a-z][a-z .'-]{0,40}(?: [a-z]{2} [a-z][a-z &-]{1,60}|, [a-z]{2} \d{5}(?:-\d{4})?), (.*\busps\b.*)$/;

// USPS's movement in two words after its place, whose town can hold a comma: "Example, Town of, WI, US, 53800, On the way".
const USPS_ON_THE_WAY = /^[a-z][a-z .,'-]{0,60}, [a-z]{2}, us, \d{5}(?:-\d{4})?, on the way$/;

/**
 * A wording's stage in Shouwu's map, the wording in `normalizeStatusWording` form. On the line into
 * Italy the delivering partner is iMile, whose rows open with its centre in 【】 ("【Milan center】Received."):
 * iMile's sentences read them. In Germany the line gives iMile's step label before its sentence ("Received,
 * 【Example DC Center】Your order has been received.", "Delivery, Your order has been shipped from 【…】."),
 * which iMile's labels read as other lines relaying iMile do. YWE's scans in the United States take YWE's own reading.
 */
function mappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(unstopped(FEDEX_PLACE.exec(wording)?.[1] ?? withoutPartnerLink(wording))) ?? pipedDetail(wording) ?? PATTERNS.find(([pattern]) => pattern.test(wording))?.[1] ?? SUB_STATUS_NAMES.get(wording)
    ?? imileRelayedStage(wording) ?? relayedSentence(wording) ?? withoutCarrierNote(wording) ?? imileLabelledStage(wording)
    ?? WORDINGS.get(unstopped(USPS_PLACE.exec(wording)?.[1] ?? '')) ?? (USPS_ON_THE_WAY.test(wording) ? 'in_transit' : undefined)
    ?? yweRelayedStage(wording) ?? labelledStage(wording);
}

// A row stored with Shouwu's label after its sentence: the sentence decides.
function labelledStage(wording: string): Stage | undefined {
  const sentence = withoutLabelAfter(wording);
  return sentence === wording ? undefined : mappedStage(sentence);
}

// The line's milestone, a pipe, then the scan it stands for in the delivering carrier's words: "Shipment is out for
// delivery | Arrived at sorting center". The milestone can run ahead of the parcel (out for delivery on the day of a
// sorting centre's arrival, or of DHL's first parcel centre), so a scan the map reads on its own gives the row its stage.
const PIPED_DETAIL = /^[^|]{1,120} \| (.+)$/;

function pipedDetail(wording: string): Stage | undefined {
  const detail = PIPED_DETAIL.exec(wording)?.[1];
  return detail === undefined ? undefined : WORDINGS.get(unstopped(detail));
}

// The last mile's own note appended to a scan: "Arrived at pick-up point. …, Carrier note: …". The line into Europe sets a
// milestone's description apart the same way, or by a space alone, as the map has it.
const CARRIER_NOTE = /, carrier note: (.*)$/;

function withoutCarrierNote(wording: string): Stage | undefined {
  return WORDINGS.get(unstopped(wording.replace(CARRIER_NOTE, ''))) ?? WORDINGS.get(unstopped(wording.replace(CARRIER_NOTE, ' $1')));
}

// The French last mile's sentence, which Shouwu gives after the country's code and before its own Chinese
// label: "FR, Votre envoi a été distribué dans la boîte à lettres.,签收…", or with its delivery label 签收 before
// the code: "签收,FR, Votre colis est livré dans votre boite aux lettres.". The sentence alone is in the map.
const RELAYED_SENTENCE = /^(?:签收,)?[a-z]{2}, (.+?)(?:,[^,]*)?$/;

// Another line writes its place before the map's wording: the airport's code ("HKG, Flight departure"), a town alone
// ("Paris, Arrived at sorting center", GOFO's sorting centre in France), the town and country either way round
// ("China-Shenzhen, …", "Shenzhen, China, …"), or the country and its code, with commas or without ("Mainland China,
// CN, …", "Mainland China CN …").
const PLACE_BEFORE = /^(?:(?:[a-z]+, [a-z]+|[a-z]+-[a-z]+|[a-z]{3,20}),|mainland china,? cn,?) (.+)$/;

function relayedSentence(wording: string): Stage | undefined {
  const sentence = RELAYED_SENTENCE.exec(wording)?.[1];
  const known = sentence === undefined ? undefined : WORDINGS.get(unstopped(sentence));
  const placed = PLACE_BEFORE.exec(wording)?.[1];
  return known ?? (placed === undefined ? undefined : WORDINGS.get(unstopped(placed)));
}

// Rows that send the parcel back to its sender: DHL's "Shipment will be returned to origin-Bad address", DPD's
// "Shipment will be returned to sender.", the Italian last mile's "Back to Sender for reason: …", La Poste's "… Il va être
// retourné à lexpéditeur.", whose apostrophe the feed drops, and the line's own "Return to sender". iMile's return
// centres say it in sentences of their own (`imileRelayedReturn`): "【Example RC】Shipment returned.".
const SENDS_BACK = /^shipment will be returned to (?:origin|sender)\b|^back to sender for reason: \S|\bil va être retourné à l['’]?expéditeur\b|^return to sender$/;

/** Whether a scan's wording sends the parcel back to its sender. */
export const shouwuSendsBack = (wording: string): boolean => SENDS_BACK.test(normalizeStatusWording(wording)) || imileRelayedReturn(wording);

/** The stage of a parcel's status code. */
export function shouwuStatusStage(code: string): Stage | undefined {
  return CODES.get(code);
}

/** The page's label for a parcel's status code. */
export function shouwuStatusLabel(code: string): string | undefined {
  return LABELS.get(code);
}

/** A scan's stage: the map, else the shared wording rules, else nothing; none for the flight's forecasts. */
export function shouwuStage(wording: string): ClassifiedWording | null {
  if (isShouwuFlightForecast(wording)) return null;
  const mapped = mappedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a parcel's status, by its code, or about a scan, by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code && CODES.has(code) ? CODES.get(code) : isShouwuFlightForecast(wording) ? undefined : mappedStage(wording)),
  // The last mile's rows after its failed delivery, minutes apart, while its station keeps the parcel, in English or Spanish.
  gaps: [...['stationed shipment', 'stationed located', 'envío estacionado', 'estacionado ubicado'].map((wording) => ({ wording,
    note: "The last mile's station keeping the parcel after a failed delivery: it says neither that the parcel waits for the recipient to collect nor that another round follows, so it names no stage." })),
  // The same station days later, the parcel to be taken out of its stock.
  { wording: 'pendiente de extracción',
    note: "The last mile's station, days after it kept the parcel, to take it out of its stock: it says neither that another round follows nor that the parcel goes back, so it names no stage." },
  // DPD's Predict notice, which names the recipient's e-mail address the adapter leaves out.
  { wording: 'predict information sent',
    note: "DPD's Predict notice sent to the recipient: it moves nothing, so the parcel keeps the stage of the scan before it." },
  // CTT Express's customer service case, which its own adapter skips.
  { wording: 'cambio nueva fecha de entrega',
    note: "CTT Express's customer service case recording a new delivery date: a case is no scan, so the parcel keeps the stage of the scan before it." },
  // Another last mile's e-mail to the recipient.
  { wording: 'email notification has been sent successfully!',
    note: "A last mile's e-mail to the recipient: it moves nothing, so the parcel keeps the stage of the scan before it." }],
  gapNote: (_code, wording) => (FLIGHT_BOOKED.test(wording)
    ? 'The flight booked for the parcel, before it flies: a forecast, so the parcel keeps the stage of the scan before it.'
    : ARRIVAL_FORECAST.test(wording)
      ? "The flight's planned landing, after it left: a forecast, so the parcel keeps the stage of the scan before it."
      : VESSEL_BOOKED.test(wording)
        ? 'The ship booked for the parcel, with its planned departure and arrival: a forecast, so the parcel keeps the stage of the scan before it.'
        : PREFERRED_DAY.test(wording)
          ? "DHL's note that the recipient booked a delivery day: a wish, not a movement, so the parcel keeps the stage of the scan before it."
          : undefined),
};
