import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// The website client's trace types: 已取件 and 已收件 (collected, received), 运输中 (in transit),
// 派件中 (out for delivery), 已代收 (held by a collection point for the recipient), 已签收 (signed for)
// and 异常通知 (exception notice). 已退回 (RETURNED) is a hub sending the parcel back, which the client's map
// draws on the move like a parcel in transit: the return under way, not its end. Redirections, address changes
// and terminations keep their wording.
const CODES = new Map<string, Stage>([['PACKED', 'accepted'], ['RECEIVED', 'accepted'], ['TRANSITING', 'in_transit'],
  ['DISPATCHING', 'out_for_delivery'], ['ARRIVED', 'ready_for_pickup'], ['SIGNED', 'delivered'],
  ['ABNORMAL', 'exception'], ['EXCEPTION', 'exception'], ['RETURNED', 'exception'], ['TERMINATED', 'exception']]);

// The English shown for a trace type's label in Chinese, which the client words more or less fully ("签收", "已签收").
const ENGLISH = new Map<string, string>([['PACKED', 'Collected'], ['RECEIVED', 'Received'], ['TRANSITING', 'In transit'],
  ['DISPATCHING', 'Out for delivery'], ['ARRIVED', 'Held at a collection point for the recipient'], ['SIGNED', 'Signed for'],
  ['ABNORMAL', 'Exception notice'], ['EXCEPTION', 'Exception notice'], ['RETURNED', 'Being returned to the sender'],
  ['TERMINATED', 'Delivery stopped']]);

/**
 * ZTO's signature at a transit warehouse that puts a new waybill on the parcel and sends it on, under the type and label of
 * any signature: only the sentence says so, "您的包裹已送达【<warehouse>】，将由中转仓换单发往目的地". Its clause and its English are the
 * scan's wording. A warehouse that signs without that clause is the parcel's address.
 */
export const ZTO_SENT_ON_CLAUSE = '您的包裹已送达中转仓，将由中转仓换单发往目的地';
export const ZTO_SENT_ON = 'At the transit warehouse, which sends it on under a new number';
const SENT_ON: ReadonlySet<string> = new Set([ZTO_SENT_ON, ZTO_SENT_ON_CLAUSE].map(normalizeStatusWording));

/** Whether a signature's sentence says the parcel goes on from a transit warehouse. */
export function ztoSentOn(sentence: string): boolean {
  return /^您的包裹已送达【[^【】]{1,100}】[，,]\s*将由中转仓换单发往目的地/u.test(sentence);
}

/** Whether a scan's wording is the one such a signature is given, in either language. */
export function isZtoSentOnWording(wording: string): boolean {
  return SENT_ON.has(normalizeStatusWording(wording));
}

// The sentence under a move, whose label is only 运输中: "快件已到达 示例转运中心" at the site itself, "快件已发往 示例网点" at the one
// it leaves, each at times with ZTO's help line in brackets after it.
const MOVE = /^快件已(到达|发往)\s*([^\s（()）【】，,。；;：:]{2,40})(?=\s*(?:[（(]|$))/u;
// A transfer centre's name; a branch is named after its town or district.
const SORTING_CENTER = /(?:转运|中转|分拨|集散)(?:中心)?$/u;

/** What the sentence under a move at `site` says happened, in ZTO's Chinese and in the English every language of the app has; undefined for one of another form. */
export function ztoMove(code: string, sentence: string, site: string): { readonly chinese: string; readonly english: string } | undefined {
  const [, step, place] = (code === 'TRANSITING' && MOVE.exec(sentence)) || [];
  if (!step || !place) return undefined;
  return { chinese: `快件已${step} ${place}`, english: step === '到达'
    ? `Arrived at a ${SORTING_CENTER.test(place) ? 'sorting center' : 'carrier facility'}`
    : `Left ${SORTING_CENTER.test(site) ? 'the sorting center' : 'a carrier facility'} for ${place}` };
}

/** The English shown for a trace's label in Chinese, by its type; undefined for other wording. */
export function ztoEnglish(code: string, wording: string): string | undefined {
  if (wording === ZTO_SENT_ON_CLAUSE) return ZTO_SENT_ON;
  // A departure told in English already, for a site named in Chinese.
  if (/^left (?:the sorting center|a carrier facility) for /i.test(wording)) return undefined;
  return /\p{Script=Han}/u.test(wording) ? ENGLISH.get(code) : undefined;
}

/**
 * A forwarder's row ZTO copies ahead of its own traces, without a type, a label or a site: the flight's departure and
 * landing, after the country in brackets, "[日本][…]干线航班起飞[…]".
 */
const FORWARDER_FLIGHT = /^(?:\[[^[\]]{1,20}\]){1,2}干线航班(?:起飞|落地)(?:\[[^[\]]{1,40}\])?$/u;

export function ztoStage(code: string, wording: string): ClassifiedWording | null {
  const stage = isZtoSentOnWording(wording) ? 'in_transit' : CODES.get(code) ?? (!code && FORWARDER_FLIGHT.test(wording) ? 'in_transit' : undefined);
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => SENT_ON.has(wording) ? 'in_transit' : code ? CODES.get(code) : FORWARDER_FLIGHT.test(wording) ? 'in_transit' : undefined, gaps: [],
};
