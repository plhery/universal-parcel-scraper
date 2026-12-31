import type { CarrierEvent } from '../../core/result/index.js';
import { statusWordings } from '../../core/status/english.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostDestinationStage, chinaPostEnglish, chinaPostRelayedStage } from '../china-post/status.js';
import { imileRelayedStage } from '../imile/status.js';
import { phlpostRelayedStage } from '../phlpost/status.js';
import { yweRelayedStage } from '../ywe/status.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string; readonly english?: string; readonly unmapped?: boolean; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * JS Express's rows carry wording and a code: its own warehouse and flight
 * lines, then those of the partners that fly, clear and deliver the parcel, in
 * their words. The map is the wording recorded in `statuses.json`, by its
 * `normalizeStatusWording` form, and the English an entry shows for its
 * Chinese, then China Post's scans, the posts' IPS scans and iMile's as JS
 * Express relays them, then the codes that settle a stage alone. The shared
 * rules read a destination agent's pickup at the airport, or a courier's
 * receipt, as an acceptance.
 */
const WORDINGS = statusWordings(ENTRIES.flatMap(({ wording, stage, english }) => stage ? [{ wording, stage, english }] : []));

/** A partner's record of the parcel's data, or a message to the recipient: no scan, so no stage. */
const GAPS = ENTRIES.filter((entry) => entry.unmapped)
  .map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }));

// Its sea and rail line to the US, worded with the days it gives: the container loaded, possibly while the export
// declaration is under way, the export release, the sailing, the arrival at the port and the unloading there, the
// container's pick-up at the port and the rail leg inland, each in transit. Its forecasts of a loading, a sailing, an
// arrival or a delivery, as the line's website updates them, move nothing (`SEA_FORECAST`).
const DAY = String.raw`\d{4}/\d{1,2}/\d{1,2}`;
const SHORT_DAY = String.raw`\d{1,2}/\d{1,2}`;
const VOYAGE = String.raw`(?:\(船名航次：[^()]{1,60}\))?`;
const SEA_LINE = new RegExp([
  String.raw`^(?:已装柜|安排报关中)，预计于${DAY}开船，预计美国时间${DAY}到港；实际以官网更新为准${VOYAGE}$`,
  String.raw`^审结放行，计划配载至[^，]{1,60}，预计${SHORT_DAY}开船，${SHORT_DAY}到港，以实际开船到港时间为准~?$`,
  String.raw`^于(?:${DAY}|${SHORT_DAY})已开船，预计到达时间(?:${DAY}|${SHORT_DAY}号?)，(?:实际以|具体)官网更新为准。?$`,
  String.raw`^已于当地 ?${DAY}号?到港。?$`,
  String.raw`^已于当地 ?${DAY}号?卸船，(?:待清关完成后转运火车|等待转运火车)。?$`,
  String.raw`^已于美国时间${DAY}号?提柜，待预约回传送仓计划~?$`,
  String.raw`^当地时间${DAY}号?铁路运输已(?:发车|到站)。?$`,
].join('|'), 'u');
const SEA_FORECAST = new RegExp([
  String.raw`^官网最新更新：?预计(?:美国时间)?${DAY}(?:开船|到港)。?$`,
  String.raw`^预配船期: ?[^，]{1,60}，预计${SHORT_DAY}开船，${SHORT_DAY}到港$`,
  String.raw`^计划配载至[^，]{1,60}官网更新预计${SHORT_DAY}开船，${SHORT_DAY}到港，以实际开船到港时间为准~?$`,
  String.raw`^计划当地${SHORT_DAY}送仓~?$`,
  String.raw`^预计派送时间为：\d{4}-\d{2}-\d{2}，具体以实际派送时间为准。?$`,
].join('|'), 'u');
const SEA_FORECAST_NOTE = "The line's forecast of a loading, a sailing, an arrival or a delivery, as its website updates it: it moves nothing, so the parcel keeps the stage of the scan before it.";
// The line's other notes, which statuses.json maps: the order, its warehouses' receipt and dispatch, the loading, the
// export declaration and the import clearance, a container held at the export declaration or rolled to a later vessel,
// and the delivery to the warehouse the shipment is booked into, with its proof of delivery.
const SEA_NOTE = /^(?:已下单(?: last mile tracking number: ?[a-z0-9]{6,40})?|(?:上海|义乌)仓 已(?:收货|发出)|货已装柜|(?:已装柜，)?始发仓出仓。?|已完成(?:报关|清关)|船司爆仓甩柜，待配载新船后同步更新~?|对应货柜其中货件单证报关卡审结，放行后配载好船期另行通知~?|已送仓，pod已上传，请及时下载~?)$/u;
// The order a sea-line note may name the last mile's number in: "已下单 Last mile tracking number:…".
const ORDER_PLACED = /^已下单 last mile tracking number: ?[a-z0-9]{6,40}$/u;

/**
 * Whether a row is one of the notes JS Express writes in Chinese on its sea and rail line to the US: the order, the
 * warehouses, the container's loading, sailing, arrival, clearance and pick-up, the rail leg inland, the delivery to the
 * booked warehouse and the line's forecasts.
 */
export function isJsExpressSeaNote(wording: string): boolean {
  const normalized = normalizeStatusWording(wording);
  return SEA_LINE.test(normalized) || SEA_FORECAST.test(normalized) || SEA_NOTE.test(normalized);
}

// iMile's booking of a new delivery after a missed one, relayed without its centre and with the day booked:
// "NDR re-delivery audit confirmed,appointment date [2026-12-02]". Like iMile's "Shipment is scheduled to" line, it
// moves nothing.
const REDELIVERY_BOOKED = /^ndr re-delivery audit confirmed\s*,\s*appointment date \[\d{4}-\d{2}-\d{2}\]$/;
const REDELIVERY_NOTE = "iMile's booking of a new delivery day after a missed delivery: it moves nothing, so the parcel keeps the stage of the scan before it.";
// The day of the next round after a missed delivery, under OIT: "Scheduled to 2026-12-09 .", iMile's "Shipment is
// scheduled to" line without its opening. A forecast, not a movement.
const DAY_SCHEDULED = /^scheduled to \d{4}-\d{2}-\d{2}\s*\.?$/;
const DAY_SCHEDULED_NOTE = 'The day booked for the next round after a missed delivery: it moves nothing, so the parcel keeps the stage of the scan before it.';
const GAP_NOTES: ReadonlyMap<string, string> = new Map(GAPS.map((gap) => [gap.wording, gap.note]));
const isGap = (normalized: string): boolean => GAP_NOTES.has(normalized) || REDELIVERY_BOOKED.test(normalized) || DAY_SCHEDULED.test(normalized)
  || SEA_FORECAST.test(normalized);

// A row worded with a bare number, a partner's code relayed without its words. A code that settles the stage alone
// still reads it; under `OIT` it names no step.
const BARE_NUMBER = /^\d{1,3}$/;
const BARE_NUMBER_NOTE = "A partner's code relayed without its words: no step it names, so it keeps the stage of the scan before it.";

// USPS's forwarding alert as JS Express relays it, with the time, day and town it names: the parcel goes on to another
// address, as USPS's own map reads its "Forwarded".
const FORWARDED = /^alert, forwarded -> your item was forwarded to a different address\b/;

// USPS's status followed by its sentence, as JS Express relays it: "On the Way, Arrived at USPS Facility -> Your item
// arrived at our USPS facility in …", or "… -> Your package is moving within the USPS network …". The sentence names
// the facility, day and time; the status before the arrow takes its own entry.
const USPS_SENTENCE = /^on the way, (.+?) -> your (?:item|package)\b/;
const uspsSentenceStage = (normalized: string): Stage | undefined => {
  const status = USPS_SENTENCE.exec(normalized)?.[1];
  return status ? WORDINGS.stage(status) : undefined;
};

// The destination courier's waybill with its reference after the wording ("Waybill Generated for …") takes the
// entry recorded without one.
const WAYBILL_REFERENCE = /^(waybill generated for) [a-z]{0,4}\d{6,30}$/;
// So does JS Express's departure with the reference of the carrier that takes the parcel on: "Departed JS Facility,
// Carrier Tracking Number: …".
const CARRIER_REFERENCE = /^(departed js facility, carrier tracking number:) ?[a-z]{0,4}\d{6,30}[a-z]{0,4}$/;
// A partner's acceptance names the country it sends the parcel on to: "Acceptance, Sent To …".
const SENT_TO = /^(acceptance, sent to) [a-z][a-z .'-]{1,40}$/;
// A line partner's sorting centre in China names its town: "Parcel received at … Sorting Centre.", then "Parcel
// processed at …" and "Parcel departure in …". Read with the town as an ellipsis, they take their entry.
const SORTING_CENTRE = /^(parcel (?:received at|processed at|departure in)) [a-z][a-z .'-]{0,40} sorting centre\.?$/;
// The US last mile's facility names its airport code and a number: "Parcel received by JFK01.".
const FACILITY_RECEIPT = /^(parcel received by) [a-z]{3}\d{1,3}\.?$/;

// J&T Express Germany's scans as the destination courier name its district and sites in 【】, mostly at the start, so
// each place makes a new wording: emptied of those names, they take their entry.
const BRACKETED = /【[^】]*】/g;
// J&T UK's pickup also names its courier and ends with its network's phone: "【…】【…】Your J&T Courier … Picked up。If
// there is any excption or complaint, please contact the network: …". It takes its entry whoever and whichever number.
const COURIER_PICKUP = /^【】【】your j&t courier\b.{0,60}?\bpicked up。if there is any exc?e?ption or complaint, please contact the network\s*[:：]/;
const COURIER_PICKUP_KEY = normalizeStatusWording('【】【】Your J&T Courier … Picked up。If there is any excption or complaint, please contact the network: …');
// Its round can end with the number to call: "Die Sendung von 【…】 in 【…】 ist unterwegs zur Zustellung.Bei Problemen oder
// Beschwerden rufen Sie bitte unsere Hotline an…".
const HOTLINE = /(?<=ist unterwegs zur zustellung\.)bei problemen oder beschwerden rufen sie bitte unsere hotline an.*$/;
// Its missed round names the depot by its code and the reason, each in square brackets: "【…】[C.BAW000] [address not found]".
const MISSED_ROUND = /^【】\[c\.[a-z]{3}\d{3}\] (?=\[)/;
const bracketedStage = (normalized: string): Stage | undefined => {
  if (!normalized.includes('【')) return undefined;
  const emptied = normalized.replace(BRACKETED, '【】').replace(HOTLINE, '').replace(MISSED_ROUND, '【…】[c.…] ');
  return WORDINGS.stage(COURIER_PICKUP.test(emptied) ? COURIER_PICKUP_KEY : emptied);
};

// Its return to a hub after the parcel left it for the delivering depot names the hub in square brackets:
// "Ihre Sendung ist zu [Beispiel HUB] zurückgekehrt.". At a depot, named by its code ("[C.BAW000]"), the same words
// are the parcel at the depot that delivers it, before its first round or back from one: it goes out again.
const RETURNED_TO = /^(ihre sendung ist zu )\[([^\]]*)\]( zurückgekehrt\.?)$/;
// Wiio writes the code's stop as a space.
const DEPOT_CODE = /^(?:c[. ])?[a-z]{3}\d{3}$/;
const isDepotReturn = (normalized: string): boolean => DEPOT_CODE.test(RETURNED_TO.exec(normalized)?.[2] ?? '');
const DEPOT_RETURN_NOTE = "J&T Express Germany's parcel back at the depot that delivers it: the adapter reads it by the scan before it, back from a round as the missed round, after a missed round or a problem as a notice, and in transit otherwise.";
const returnedTo = (_: string, opening: string, site: string, end: string): string => `${opening}[${DEPOT_CODE.test(site) ? 'c.baw000' : ''}]${end}`;

/**
 * J&T Express Germany's parcel at its delivering depot ("Ihre Sendung ist zu [C.BAW000] zurückgekehrt.") read by the
 * scan before it, in a history newest first: back from a round it is the missed round, after a missed round or a
 * problem that scan told again, a notice, and in transit otherwise.
 */
export function readJsExpressDepotReturns(events: readonly CarrierEvent[]): void {
  let previous: string | undefined;
  for (const event of [...events].reverse()) {
    if (isDepotReturn(normalizeStatusWording(event.description ?? ''))) {
      if (previous === 'out_for_delivery') event.stage = 'failed_attempt';
      else if (previous === 'failed_attempt' || previous === 'exception') Object.assign(event, { stage: previous, stage_source: 'none' });
    }
    if (event.stage && event.stage !== 'pending') previous = event.stage;
  }
}

// JS Express's notice that the destination courier could not deliver the parcel and holds it until the recipient
// contacts it, with that courier's phone and email: "交货异常，投递失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系当地，
// 当地电话：…邮箱：…" ("delivery exception, delivery failed; the costs of a return or destruction past the deadline are as
// billed; please have the recipient contact the local courier"). The parcel waits on the recipient, not on another round.
// Its English is "Delivery exception, failed. Fees per invoice. Recipient to contact local office, phone:…", and after a
// courier found no access it ends with that courier's support page. A wrong or unknown address opens
// the same notice: "收件人地址不详或有误，派送失败，逾期退回或销毁的具体费用以账单为准，麻烦让收件人联系下当地，当地电话…", and so does
// the recipient's refusal: "收件人拒收，投递失败，逾期退回或销毁…". The address notice in English: "Address incomplete/incorrect,
// delivery failed. Fees per invoice. Recipient to contact local office, Phone:…", or "The address is insufficient. Could
// you please ask the recipient to contact their local phone number:…".
const HELD_FOR_RECIPIENT = /^(?:交货异常，投递失败|收件人拒收，投递失败|收件人地址不详或有误，派送失败)，逾期退回或销毁|^unable to access delivery location, delivery failed\. (?:could you )?please ask the recipient to contact\b|^(?:delivery exception, failed|address incomplete\/incorrect, delivery failed)\. fees per invoice\b|^the address is insufficient\. could you please ask the recipient to contact\b/;

// A parcel on its way back: the delivering courier sending it to its return centre ("【CADIZ 3】Parcel shipped to
// 【Return Center】.", "Su paquete ha llegado a Return Center") and receiving it there ("【Return Center】Arrived."), and
// USPS's alert that names no attempt ("Alert, Moved, Left no Address -> Your item was returned to the sender on …").
const SENT_BACK = /^【return center】arrived\b|\bshipped to ?【return center】|\bha llegado a return center\b|^alert, .{1,80} -> your item was returned to the sender\b/;

// The posts' IPS scans, which JS Express relays after the office's country in capitals: "CHINA Send item to customs",
// "PHILIPPINES Enroute to delivery office". China Post's posting there is its receipt of the parcel JS Express
// collected days before: on its way, not an acceptance.
const ipsStage = (normalized: string): Stage | undefined => {
  const stage = phlpostRelayedStage(normalized);
  return stage === 'accepted' ? 'in_transit' : stage;
};

// iMile's receipt at the airport of departure, relayed without its centre and with the flight it books: "Origin port
// warehouse receive，Flight Schedule ETD【HKG】…, ETA【AMS】…", in transit as iMile reads it.
const ORIGIN_PORT = /^origin port warehouse receive\s*[,，]\s*flight schedule etd\b/;

// iMile's scans as its destination courier, which open with the centre's name in 【】, take iMile's reading. China
// Post's labels for the destination leg, in Chinese, take its reading too, and so do YWE's scans in the United States.
const mappedStage = (normalized: string): Stage | undefined =>
  WORDINGS.stage(normalized.replace(WAYBILL_REFERENCE, '$1').replace(CARRIER_REFERENCE, '$1').replace(SENT_TO, '$1 …')
    .replace(RETURNED_TO, returnedTo).replace(SORTING_CENTRE, '$1 … sorting centre.').replace(FACILITY_RECEIPT, '$1 ….')) ?? bracketedStage(normalized)
    ?? (ORIGIN_PORT.test(normalized) || SEA_LINE.test(normalized) ? 'in_transit' : undefined)
    ?? (ORDER_PLACED.test(normalized) ? 'registered' : undefined)
    ?? (FORWARDED.test(normalized) ? 'in_transit' : undefined)
    ?? (HELD_FOR_RECIPIENT.test(normalized) || SENT_BACK.test(normalized) ? 'exception' : undefined)
    ?? uspsSentenceStage(normalized)
    ?? chinaPostRelayedStage(normalized)
    ?? chinaPostDestinationStage(normalized)
    ?? ipsStage(normalized)
    ?? imileRelayedStage(normalized)
    ?? yweRelayedStage(normalized);

/** The stage JS Express's map gives a row's wording. */
export function jsExpressMappedStage(wording: string): Stage | undefined {
  return mappedStage(normalizeStatusWording(wording));
}

/** The delivering depot's receipt, before each round and again after a missed delivery: a notice (see the parser). */
export const isJsExpressDepotReceipt = (wording: string): boolean => normalizeStatusWording(wording) === 'received at local depot';

/** A wording the map records as moving nothing, a partner's record of the parcel's data or a notice: no stage of its own. */
export const isJsExpressGap = (wording: string): boolean => isGap(normalizeStatusWording(wording));

// The local courier's phone and email, which end JS Express's notice of a parcel held for its recipient (`HELD_FOR_RECIPIENT`).
const LOCAL_CONTACTS = /[，,]\s*当地电话.*$/su;

/** The English shown for a row's wording in Chinese, or undefined. A notice reads the same whatever contacts end it. */
export const jsExpressEnglish = (wording: string): string | undefined => {
  const normalized = normalizeStatusWording(wording);
  return WORDINGS.english(normalized) ?? WORDINGS.english(normalized.replace(LOCAL_CONTACTS, ''));
};

// The feed that words China Post's arrival for the customer calls the parcel a 快件 and adds the centre's slogan,
// where the other has 邮件 and the centre alone.
const CUSTOMER_WORDING = /^快件(到达|离开)(【[^【】]{1,80}】)(?:，.*)?$/u;

/**
 * The English the adapter shows for a row in Chinese: its entry's in the map, or, for one of China Post's domestic
 * scans the tracker relays, the English China Post's adapter shows, which leaves out the office an arrival or a
 * departure names. Other wording gives undefined.
 */
export function jsExpressShownEnglish(wording: string): string | undefined {
  const english = jsExpressEnglish(wording);
  const text = wording.trim().replace(CUSTOMER_WORDING, '邮件$1$2');
  if (english || !/\p{Script=Han}/u.test(text)) return english;
  const normalized = normalizeStatusWording(text);
  return chinaPostRelayedStage(normalized) || chinaPostDestinationStage(normalized) ? chinaPostEnglish(text) : undefined;
}

/**
 * The stage of a row's code where the code settles it alone. Most rows are `OIT`, in transit, whatever
 * happened; others group the customs, the hand-overs and the courier's exceptions, forwards among them.
 */
const CODE_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['OIR', 'registered'], ['OPU', 'accepted'], ['DIG', 'out_for_delivery'], ['DOD', 'ready_for_pickup'], ['DDF', 'failed_attempt'],
  ['DSD', 'delivered'],
]);

// A bare collection or receipt names neither who took the parcel nor where. Under `OIT`, JS Express's code for a parcel
// on its way, it is a line's agent, or the courier it books, taking the parcel on after its departure from origin; under a code that
// settles the stage alone, such as a delivery's, the code reads it, as a recipient's collection at a pickup point.
const BARE_IN_TRANSIT = new Set(['collected', 'received', 'picked up', 'parcel received']);
// USPS's acceptance, after its place, is the last-mile carrier taking over a parcel already on its way under `OIT`.
const USPS_ACCEPTANCE = /(?:^|, )accepted at usps (?:origin |regional )?facility$/;
// Under the delivery code, China Post's words for a parcel signed for back at the sender's office.
const deliveredBack = (wording: string): boolean => /退回/.test(wording) && classifyWording(wording, 'in_transit').stage === 'returned';
const codeStage = (code: string | null, normalized: string): Stage | undefined => !code ? undefined
  : CODE_STAGES.get(code)
    ?? (code === 'OIT' && (BARE_IN_TRANSIT.has(normalized) || USPS_ACCEPTANCE.test(normalized)) ? 'in_transit' : undefined);

/**
 * A row's stage: the map, else its code, else the shared wording rules, else nothing. A recorded gap has none. The
 * delivery code also covers China Post's delivery back to the sender ("您的邮件已代签收【原收寄局收】，成功退回至寄件人"), which
 * its words tell apart.
 */
export function jsExpressStage(wording: string, code: string | null = null): ClassifiedWording | null {
  if (isGap(normalizeStatusWording(wording))) return null;
  const mapped = jsExpressMappedStage(wording) ?? codeStage(code, normalizeStatusWording(wording));
  if (mapped === 'delivered' && code === 'DSD' && deliveredBack(wording)) return { stage: 'returned', source: 'carrier_map' };
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  // The adapter stages a return to the depot by the scan before it, which a row does not keep.
  stage: (code, wording) => isGap(wording) || isDepotReturn(wording) ? undefined : code === 'DSD' && deliveredBack(wording) ? 'returned' : mappedStage(wording) ?? codeStage(code, wording),
  gaps: GAPS,
  // A gap is one by its wording, whatever code the row carries.
  gapNote: (_code, wording) => GAP_NOTES.get(wording) ?? (REDELIVERY_BOOKED.test(wording) ? REDELIVERY_NOTE : undefined)
    ?? (DAY_SCHEDULED.test(wording) ? DAY_SCHEDULED_NOTE : undefined)
    ?? (SEA_FORECAST.test(wording) ? SEA_FORECAST_NOTE : undefined)
    ?? (BARE_NUMBER.test(wording) ? BARE_NUMBER_NOTE : undefined)
    ?? (isDepotReturn(wording) ? DEPOT_RETURN_NOTE : undefined),
};
