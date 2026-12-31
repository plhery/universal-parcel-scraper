
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { sinceLastMove, sinceLastRound } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { onReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { SF_FLIGHT_CODES, sfExpressEventStatus, sfExpressReturnStarts, sfExpressSummaryStatus } from './status.js';

const PROVIDER = 'SF Express';
const MAX_EVENTS = 100;

export function normalizeSfExpressNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?:SF\d{13}|\d{12})$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'SF Express requires a 12-digit number or SF followed by 13 digits');
  }
  return number;
}

// The clock of every scan this route query returns, wherever its site is:
// UTC+08:00, the time of mainland China, Hong Kong, Macau and Taiwan, none of
// which keeps daylight saving. SF's international history, which gives each
// scan its offset, places the scans of its sites abroad at the instants these
// clocks give on UTC+08:00, not on the sites' own clocks, and flights only take
// a plausible time on that reading.
const CLOCK_ZONE = 'UTC+8';

/** A scan's wall clock, as an offset-less ISO string, and its instant on the query's clock. */
function scanTime(raw: unknown): { local: string; time: string } {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    throw new SchemaError(PROVIDER, 'SF Express returned an invalid scan date');
  }
  // UTC here only validates calendar components.
  const parsed = DateTime.fromFormat(raw, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' });
  const local = parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : '';
  const time = local ? isoTime(local, CLOCK_ZONE)?.iso : undefined;
  if (!time) throw new SchemaError(PROVIDER, 'SF Express returned an invalid scan date');
  return { local, time };
}

function remarkText(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 10_000) throw new SchemaError(PROVIDER, 'SF Express returned an invalid scan remark');
  const $ = load(raw, null, false);
  $('script, style, iframe, img, input, button').remove();
  return clean($.root().text(), 1_000);
}

// The English remarks name some sites in Chinese with their English name in
// brackets after it, as 【<Chinese>（<English>）】. The English name stays.
const BILINGUAL_SITE = /【([^【】（）()]*\p{Script=Han}[^【】（）()]*)[（(]([^【】（）()\p{Script=Han}]*\p{Script=Latin}[^【】（）()\p{Script=Han}]*)[）)]】/gu;
const englishSites = (text: string): string => text.replace(BILINGUAL_SITE, (_, _chinese: string, english: string) => `【${english.trim()}】`);

// The airport cities and airports abroad that SF's flight remarks name in Chinese only, even in English: "stopped
// in 【安克雷奇】", "on 【a flight from 中国香港国际机场 to 迈阿密国际机场, with a stopover at 安克雷奇国际机场】".
// They read in English, as a bracket's whole name or an airport of a flight. A mainland site keeps SF's name.
const FLIGHT_PLACES: Readonly<Record<string, string>> = {
  安克雷奇: 'Anchorage', 罗克福德: 'Rockford', 奇姆肯特: 'Shymkent',
  安克雷奇国际机场: 'Anchorage International Airport', 中国香港国际机场: 'Hong Kong International Airport',
  迈阿密国际机场: 'Miami International Airport', 阿姆斯特丹机场: 'Amsterdam Airport', 樟宜机场: 'Changi Airport',
  洛杉矶国际机场: 'Los Angeles International Airport', 仁川国际机场: 'Incheon International Airport',
  列日机场: 'Liège Airport', 特拉维夫本古里安机场: 'Tel Aviv Ben Gurion Airport',
};
const FLIGHT_AIRPORT = new RegExp(Object.keys(FLIGHT_PLACES).sort((a, b) => b.length - a.length).join('|'), 'gu');
// A flight's take-off: "a flight from <airport> to <airport>, with a stopover at <airport>", where SF can leave the
// airports empty and give only the stopover's site code ("a flight from to , with a stopover at ANC01R").
const FLIGHT = /^a flight from\s*(.*?)\s+to\s*(.*?)\s*(?:[,，]\s*with a stopover at\s*(.*?))?\s*$/iu;
const englishFlightPlaces = (text: string): string => text.replace(/【([^【】]*)】/gu, (whole, site: string) => {
  const name = FLIGHT_PLACES[site.trim()];
  if (name) return `【${name}】`;
  return FLIGHT.test(site) ? `【${site.replace(FLIGHT_AIRPORT, (airport) => FLIGHT_PLACES[airport]!)}】` : whole;
});

// Some remarks come in Chinese whatever the reader's language, one template each: the flight SF put the shipment on
// from an airport city near the planned one (105), a truck on a long-distance run near a city, with the distance to the
// next station (310), and a departure for a site named without brackets (36). They read in English, the places as SF
// writes them; the flight's closing assurance, faster and safe, is left out.
const CHINESE_REMARKS: readonly (readonly [RegExp, (...parts: string[]) => string])[] = [
  [/^快件在【([^【】]+)】飞往【([^【】]+)】航班上，已起飞。(为保障时效，我们已为您配置邻近机场城市的最优航班资源发运，时效更优，安全无忧。)?$/u,
    (from, to, nearby) => `The shipment is on the flight from 【${from}】 to 【${to}】, and the flight has taken off.`
      + (nearby ? ' To keep to the delivery time, we have sent it on the best flight from a nearby airport city.' : '')],
  [/^车辆正在长途运输中，车辆临近【([^【】]+)】(?:，距离下一站约【([^【】]+)】KM)?，请您放心。?$/iu,
    (near, distance) => `The vehicle is on a long-distance run, near 【${near}】${distance ? `, about 【${distance}】 km from the next station` : ''}.`],
  [/^快件离开\s*【([^【】]+)】\s*[，,]\s*已在发往(\S.{0,60}?)的路上。?$/u,
    (from, to) => `The shipment has departed from 【${from}】 and is on its way to ${to}`],
];

// A delivery SF words with two parts in brackets, the first left empty and the second naming who signed:
// "Delivered (，<name>)". The scan reads "Delivered", and the name is who signed for the parcel.
const DELIVERED_TO = /^Delivered\s*\(\s*[，,]\s*([^()（）【】，,]{1,80}?)\s*\)$/u;

/** A remark SF words in Chinese only, in English; any other remark as it is. */
function englishRemark(text: string): string {
  for (const [template, english] of CHINESE_REMARKS) {
    const match = template.exec(text);
    if (match) return english(...match.slice(1).map((part) => part ?? ''));
  }
  return text;
}

// SF posts the truck's position on a long-distance run on a timer, every four hours to the second, each near the city
// it then passes: a position report, not a handling of the shipment.
const TIMED_POSITION_CODE = '310';

// A service point's brackets can hold its street address after its name: "【<name>，Address：<address>】".
const ADDRESS = /\s*[，,]\s*(?:address|地址)\s*[:：]/iu;
function withoutAddresses(text: string): string {
  return text.replace(/【([^【】]*)】/gu, (whole, site: string) => {
    const cut = ADDRESS.exec(site);
    if (!cut) return whole;
    const name = site.slice(0, cut.index);
    // A Chinese name keeps the English one in its brackets: 【<Chinese>（<English>，Address：…）】.
    return /[（(][^（(）)]*$/u.test(name) ? `【${name}）】` : `【${name}】`;
  });
}

// What SF's template leaves of a remark whose fields are empty: an address after a service point abroad, "【<name>，Address：】",
// and a flight without its airports, "on 【a flight from to , with a stopover at XXX01R 】and has already taken off".
const EMPTY_ADDRESS = /\s*[，,]\s*(?:address|地址)\s*[:：]\s*(?=[)）]?】)/giu;
const EMPTY_FLIGHT = /\s*【\s*a flight from\s+to\s*(?:[,，][^【】]*)?】\s*/iu;
const withoutEmptyFields = (text: string): string => text.replace(EMPTY_ADDRESS, '').replace(EMPTY_FLIGHT, ' a flight ');

// Where a parcel waits for its recipient: the Hive Box locker a remark names (125), "… to HIVE BOXPlease pick up your
// shipment at 【<locker>】 with the pickup code.", or the partner store (657), "… handed over to SF CVS (<store>).".
const PICKUP_SITES: ReadonlyMap<string, RegExp> = new Map([
  ['125', /\bpick up your shipment at\s*【([^【】]*\p{L}[^【】]*)】/iu],
  ['657', /\bSF CVS\s*[(（]\s*([^()（）]*\p{L}[^()（）]*?)\s*[)）]/iu],
]);
// A store's brackets can hold its address and phone too: "SF CVS (<store>，<address>，联系电话：<phone>)".
const STORE_PHONE = /\s*[，,]?\s*(?:联系电话|聯繫電話|contact (?:number|phone))\s*[:：].*$/isu;
/** The locker or store a waiting parcel's remark names, its address on the next line when the remark gives one. */
function pickupSite(remark: string, code: string): string | undefined {
  const site = PICKUP_SITES.get(code)?.exec(remark)?.[1]?.replace(STORE_PHONE, '');
  const parts = site?.split(ADDRESS) ?? [];
  const [name = '', address = ''] = parts.length === 1 && code === '657' ? parts[0]!.split(/[，,](.*)/su) : parts;
  return [name, address].map((part) => clean(part, 200)).filter(Boolean).join('\n') || undefined;
}

// A courier's remark names them and gives their number: "… is being delivered by <name> (contact
// number: <number>. Please answer the call …)". The remark keeps both; its place is read without them.
const CONTACT = /\s*[（(]\s*(?:contact (?:number|phone)|联系电话|聯繫電話)\s*[:：].*$/isu;
const COURIER = /\s+by\s+[^()（）]{1,40}?(?=\s*[（(]\s*(?:contact (?:number|phone)|联系电话|聯繫電話)\s*[:：])/iu;
// That courier and their number, and who a delivery names as "Signed by 3rd party (<name>).": a person, a desk or a station.
const ROUND_COURIER = /\bis being delivered by\s+(?!(?:the|a|our)\b)([^()（）【】,，]{2,40}?)\s*[（(]\s*contact (?:number|phone)\s*[:：]\s*(\+?\d[\d* -]{5,18}\d)?/iu;
const THIRD_PARTY = /^Signed by 3rd party\s*[（(]\s*([^()（）]{1,80}?)\s*[)）]/iu;
const withoutContact = (text: string): string => CONTACT.test(text) ? text.replace(COURIER, ' by the courier').replace(CONTACT, '') : text;

// A remark names the site of its scan in its first brackets: "The shipment has arrived at 【A】",
// "Shipment loaded at 【A】, prepare to send to 【B】". Some name it without them: one waiting in
// transit, "Shipment in transit at AU,TOWN, please wait in patience", and an operation centre's
// departure (302) and arrival (305), "The shipment has departed from A ,has been sent to B" and
// "The shipment has arrived atA". A remark about a courier or whoever signed may name a person
// there instead, and a country code given twice, "AU,AU", is no place. The place waited in leads
// with its country and ends with its town, "US,TX,TOWN"; it reads town first, "TOWN, TX, US". So does a
// site SF names behind its country's code: "CN Example Province Example Hub", "US TOWN Gateway01A".
const PERSON = /courier|deliver(?:y|er) ?(?:man|person|staff)|sign(?:ed|er)|recipient|收派员|快递员|派件员|配送员|签收|簽收|联系|聯繫/iu;
// A pickup's brackets can hold the courier in place of a site: "collected by SF Express【<name>，tel：<number>】".
const PHONE = /\b(?:tel|phone|mobile)\s*[:：]|电话|電話|手机|手機|\d{8}/iu;
// A remark saying when SF will next update the shipment names that time in its brackets: "at 【22日凌晨】".
const UPDATE_AT = /\bupdate your shipment status at\b/iu;
const IN_TRANSIT_AT = /\bin transit at\s+([^【】]*?\p{L}[^【】]*?)\s*[,，]\s*please wait/iu;
const CENTRE: ReadonlyMap<string, RegExp> = new Map([
  ['302', /\bdeparted from\s*([^【】,，]*?\p{L}[^【】,，]*?)\s*[,，]\s*has been sent to\b/iu],
  ['305', /\barrived at\s*([^【】,，]*?\p{L}[^【】,，]*?)\s*$/iu],
  // A line-haul's departure, in square brackets: "The shipment departs from [A] and is bound for [B]."
  ['105', /\bdeparts from\s*\[([^[\]]*\p{L}[^[\]]*)\]/iu],
]);
const COUNTRY_TWICE = /^([A-Z]{2})\s*[,，]\s*\1$/iu;
const COUNTRY_FIRST = /^[A-Z]{2}\s*[,，]/u;
const COUNTRY_BEFORE = /^([A-Z]{2})\s+(\p{L}[^,，]*)$/u;
// SF names its own network nodes abroad by country, "CB" (cross-border), a role and a node code, with no
// town: "CN CB Subcontractor01AB", "CN CB 01A". The scan stays; its node code is no place.
const NODE_ONLY = /^[A-Z]{2}(?:\s+CB)?(?:\s+(?:subcontractor|business(?:\s+station)?|gateway|distribution\s+cent(?:er|re)|service\s+point))?\s*\d[A-Z0-9]*$/iu;
// A depot's code beside the town of a place waited in: "NL,TOWN,NL0001", "PT,TOWN,PT P01".
const DEPOT_CODE = /^(?:[A-Z]{2}\s*[A-Z]?|[A-Z])\d+$/u;
function scanSite(remark: string, code: string): string | undefined {
  const bracketed = /【([^【】]*\p{L}[^【】]*)】/u.exec(remark);
  const waited = bracketed ? null : IN_TRANSIT_AT.exec(remark);
  const site = (bracketed ?? waited ?? CENTRE.get(code)?.exec(remark))?.[1]?.trim();
  // A flight took off from its first airport.
  const flight = bracketed && site ? FLIGHT.exec(site) : null;
  const place = flight ? flight[1] : site;
  if (!place || place.length > 100 || COUNTRY_TWICE.test(place) || NODE_ONLY.test(place) || PERSON.test(remark) || PHONE.test(place) || UPDATE_AT.test(remark)) return undefined;
  return waited && COUNTRY_FIRST.test(place) ? place.split(/[,，]/u).map((part) => part.trim()).filter((part) => part && !DEPOT_CODE.test(part)).reverse().join(', ')
    : place.replace(COUNTRY_BEFORE, '$2, $1');
}

// A site's own code, given with each of its scans: an area code of mainland China, Hong Kong or Macau and the site's
// letters, "579WB01A". A bare area code is a truck's position near that town. Abroad the code is an airport's, which a
// partner's delivery far from it still carries.
const SITE_CODE = /^\d{3}[A-Z][A-Z\d]*$/;
interface SiteScan { event: CarrierEvent; site: string; point?: string }
/**
 * The place of a scan whose remark names none, a pickup by a courier, a round or a delivery: the site that carries its
 * code in another scan of the parcel. The oldest scan that names it does, so a scan keeps its place as others follow.
 */
function placeBySiteCode(newestFirst: readonly SiteScan[]): void {
  const named = new Map<string, string>();
  for (const { event, site, point } of [...newestFirst].reverse()) {
    if (event.location && !point && !event.timed_position && SITE_CODE.test(site) && !named.has(site)) named.set(site, event.location);
  }
  for (const { event, site } of newestFirst) {
    const place = event.location ? undefined : named.get(site);
    if (place) event.location = place;
  }
}

/** A promise's instant, on the clock the scans keep. */
function promised(raw: unknown): { iso: string; timestamp: number } | null {
  const local = typeof raw === 'string' ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\+.*)?$/.exec(raw) : null;
  return local ? isoTime(`${local[1]}T${local[2]}`, CLOCK_ZONE) : null;
}

/** The hours SF's placeholder estimate takes, on the clock of its scans. */
const DAY_SLOTS = [12, 18, 20, 22];

/**
 * The delivery estimate SF's page shows as "Estimated to arrive before", or that SF is working it out again, which
 * withdraws the one before. For a shipment past SF's promise (`promiseTime`), or under way before it, the time can be
 * a slot of whatever day it is asked on, UTC+08:00, wherever the parcel is, and after the day's last slot the next
 * noon: a placeholder, which gives none.
 */
function deliveryEstimate(shipment: Record<string, unknown>, readAt: number): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_withdrawn'> {
  const terms = shipment.pisDeliveryTm;
  if (shipment.signed !== false || !isRecord(terms) || !clean(shipment.destination, 100)) return { expected_delivery: null };
  const estimate = promised(terms.queryPromise);
  if (!estimate) return { expected_delivery: null };
  if (shipment.delay === true) return { expected_delivery: null, expected_delivery_withdrawn: true };
  const promise = promised(terms.promiseTime);
  const now = DateTime.fromMillis(readAt, { zone: CLOCK_ZONE });
  const slot = (day: DateTime, hour: number) => day.startOf('day').set({ hour }).toMillis();
  const rolling = DAY_SLOTS.some((hour) => estimate.timestamp === slot(now, hour))
    || (now.hour >= DAY_SLOTS.at(-1)! && estimate.timestamp === slot(now.plus({ days: 1 }), DAY_SLOTS[0]!));
  const placeholder = !promise || promise.timestamp <= readAt || (rolling && estimate.timestamp !== promise.timestamp);
  return { expected_delivery: placeholder || estimate.timestamp <= readAt ? null : estimate.iso };
}

/** What a status says once SF turned the parcel back to its sender. */
const onTheWayBack = ({ stage }: ClassifiedStatus): ClassifiedStatus => {
  const back = returnLegStage(stage);
  return { stage: back, status: languageStageStatus(back) };
};

/** Parse the anonymous Taiwan routes endpoint, never a logged-in waybill detail. */
export function parse(payload: unknown, trackingNumber: string, readAt = Date.now()): CarrierResult {
  const number = normalizeSfExpressNumber(trackingNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  if ((payload.code === 1 && typeof payload.detailMessage === 'string' && /captcha\s+verification failure/i.test(payload.detailMessage))
    || payload.code === 70000) throw new ChallengeError(PROVIDER);
  if (payload.code === 60000) throw new ChallengeError(PROVIDER, 'SF Express restricted the tracking query');
  if (payload.code === 500) throw new IndeterminateError(PROVIDER);
  if (payload.success !== true || payload.code !== 0 || !Array.isArray(payload.result)
    || payload.result.length > 20 || payload.result.some((entry) => !isRecord(entry))) throw new SchemaError(PROVIDER);
  // SF also answers an empty success envelope for waybills it has scanned. It answered, so the reason
  // tells it from an outage.
  if (!payload.result.length) throw new IndeterminateError(PROVIDER, 'SF Express returned no shipment', { reason: 'portal_not_found' });
  const results = payload.result.filter(isRecord).filter((entry) => entry.id === number);
  if (results.length !== 1) throw new SchemaError(PROVIDER, 'SF Express returned a different or ambiguous shipment');
  const shipment = results[0]!;
  if (!Array.isArray(shipment.routes) || !shipment.routes.length || shipment.routes.length > 500) {
    throw new SchemaError(PROVIDER, 'SF Express returned incomplete tracking history');
  }
  const scans: { local: string; time: string; status: ClassifiedStatus | undefined; event: CarrierEvent; site: string; signer?: string; courier?: RegExpExecArray; point?: string }[] = [];
  const seen = new Set<string>();
  for (const raw of shipment.routes) {
    if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'SF Express returned an invalid scan');
    const text = remarkText(raw.remark);
    // The portal removes these access links from history. They are not scans,
    // and the mere existence of a proof link does not establish delivery.
    if (/(?:AWB Info & POD|运单资料&签收图|運單資料&簽收圖)/.test(text)) continue;
    if (!text) throw new SchemaError(PROVIDER, 'SF Express returned an empty scan');
    const { local, time } = scanTime(raw.scanDateTime);
    const code = clean(raw.opCode, 64);
    const reason = clean(raw.stayWhyCode, 64);
    if (!/^[A-Z0-9_-]{1,64}$/.test(code)) throw new SchemaError(PROVIDER, 'SF Express returned an invalid operation code');
    const status = sfExpressEventStatus(code, reason, text);
    // The remark keeps SF's wording without its empty fields, with the English name of a site it also names in Chinese or
    // of an airport city abroad, and the English of a remark SF words in Chinese only.
    const remark = englishRemark(englishFlightPlaces(englishSites(withoutEmptyFields(text))));
    const signer = status?.status === 'delivered' ? DELIVERED_TO.exec(remark)?.[1] : undefined;
    const description = signer ? 'Delivered' : remark;
    const taker = signer ?? (status?.status === 'delivered' ? THIRD_PARTY.exec(remark)?.[1] : undefined);
    const courier = status?.stage === 'out_for_delivery' ? ROUND_COURIER.exec(remark) : null;
    const site = status?.status === 'delivered' ? undefined : scanSite(withoutContact(englishFlightPlaces(englishSites(withoutAddresses(text)))), code);
    const event: CarrierEvent = { time, provider_code: code, description,
      ...(site ? { location: site } : {}),
      ...(status ? { stage: status.stage } : {}),
      ...(code === TIMED_POSITION_CODE ? { timed_position: true as const } : {}),
    };
    const point = status?.stage === 'ready_for_pickup' ? pickupSite(remark, code) : undefined;
    const key = JSON.stringify([local, event.description, code, reason]);
    if (!seen.has(key)) { scans.push({ local, time, status, event, site: clean(raw.zoneCode, 64), ...(taker ? { signer: taker } : {}),
      ...(courier ? { courier } : {}), ...(point ? { point } : {}) }); seen.add(key); }
  }
  if (!scans.length) throw new SchemaError(PROVIDER, 'SF Express returned no historical scans');
  // The official frontend orders by these same wall clocks, which share one zone.
  if (listsNewestFirst(scans.map(({ event }) => event)) === false) scans.reverse();
  scans.sort((a, b) => b.local.localeCompare(a.local));
  placeBySiteCode(scans);
  // Customs clearance before the first flight, with a flight after it, is the export clearance at origin: the
  // shipment goes on abroad, so the scan is in transit. Without a later flight it may be an import by road.
  let firstFlight = -1;
  scans.forEach((scan, index) => { if (SF_FLIGHT_CODES.has(scan.event.provider_code!)) firstFlight = index; });
  scans.forEach((scan, index) => {
    if (firstFlight < 0 || index <= firstFlight || scan.status?.stage !== 'customs') return;
    scan.status = { stage: 'in_transit', status: 'in_transit' };
    scan.event.stage = 'in_transit';
  });
  // The scans after SF turns the parcel back, or takes the customer's request to, are its way back to the sender.
  let back = false;
  for (const scan of [...scans].reverse()) {
    if (back && scan.status) {
      Object.assign(scan.event, onReturnLeg(scan.status.stage));
      scan.status = onTheWayBack(scan.status);
    } else if (scan.status?.stage === 'returned' || sfExpressReturnStarts(scan.event.provider_code!, scan.event.description!)) back = true;
  }
  const latest = scans[0]!;
  const stages = scans.map(({ event }) => event);
  // The courier of the newest round, until the parcel moves on; one on the way back is the sender's.
  const [, courier, phone] = (back ? undefined : scans.slice(0, sinceLastMove(stages).length).find((scan) => scan.courier)?.courier) ?? [];
  const state = clean(shipment.expressState, 64);
  const summary = sfExpressSummaryStatus(state, shipment.signed === true);
  const summaryStatus = back && summary ? onTheWayBack(summary) : summary;
  // State 99 is broad transit: a mapped delivery-round scan is more precise.
  const status = state === '99' ? latest.status ?? summaryStatus : summaryStatus ?? latest.status;
  const summaryText = new Map([['2', 'Cancelled'], ['3', 'Forwarded'], ['4', 'Returned to sender'], ['5', 'Held'], ['6', 'Lost']]).get(state);
  const service = clean(shipment.productCode, 32) ? clean(shipment.productName, 80) : '';
  // A delivered parcel's newest delivery scan dates its delivery.
  const delivery = status?.status === 'delivered' ? scans.find((scan) => scan.status?.status === 'delivered') : undefined;
  // The locker or store where the parcel waits or was collected, until it moves on or goes out again.
  const point = status?.stage === 'ready_for_pickup' || delivery
    ? scans.slice(0, sinceLastRound(stages).length).find((scan) => scan.point)?.point : undefined;
  return { status: status?.status ?? 'unknown', ...(status ? { current_stage: status.stage } : {}),
    last_status_text: status?.status === 'delivered' ? delivery?.event.description ?? 'Delivered' : summaryText ?? latest.event.description,
    last_update: latest.time, ...(delivery ? { delivered_at: delivery.time } : {}), ...(delivery?.signer ? { signed_by: delivery.signer } : {}),
    ...(courier ? { courier_name: courier } : {}), ...(phone ? { courier_phone: phone } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(status?.status === 'delivered' || status?.stage === 'returned' || back ? { expected_delivery: null } : deliveryEstimate(shipment, readAt)),
    ...(service ? { service_name: service } : {}),
    events: scans.slice(0, MAX_EVENTS).map((scan) => scan.event),
    ...(scans.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
