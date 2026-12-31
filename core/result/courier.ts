import type { CarrierEvent, CarrierResult } from './index.js';
import { newestFirst } from './pickup.js';

/** The person on a parcel's round, and the phone the carrier gives for them. */
export interface NamedCourier { readonly name?: string; readonly phone?: string }

export const ROLE = '(?:快递|派件|派送|配送|业务|投递|揽投|收派|送货|揽收)员|(?:快递|配送|京东|派件|日日顺)小哥|配送人员|派送人员|派件人员|派件人|派送人|司机';
const MOBILE = String.raw`(?<![\dA-Za-z])(?:\+?86[\s-]?)?1[3-9]\d(?:\d|\*){8}(?!\d)`;
const PHONE = new RegExp(String.raw`${MOBILE}|(?<![\dA-Za-z-])0\d{2,3}-?\d{7,8}(?!\d)`, 'u');
// A Chinese name, a minority's with its dot, or one in Latin letters.
const NAME = String.raw`(?:(?!正在|正派|为您|派件|派送|配送)\p{Script=Han}){2,4}(?:[·•.]\p{Script=Han}{1,8})?|\p{Script=Latin}[\p{Script=Latin} .'’-]{1,40}`;
const NAME_LABEL = String.raw`(?:姓名\s*[:：]?\s*)?`;
// What follows a name: its phone, the end of its bracket or clause, or what the courier is doing.
const AFTER = String.raw`(?=\s*(?:[】\]）)（(\[【，,、；;。:：/|]|\+?\d|正在|正|将|会|为您|电话|手机|联系|派件|派送|配送|$))`;
// "派件员: <name>（<phone>）", "快递员【<name>,<phone>】", "业务员【<branch>-<name>】", "快递员[<name>][<phone>]", "快递员<name>正在派件", "派送员-<name>（<phone>）".
const AFTER_ROLE = new RegExp(String.raw`(?:${ROLE})\s*(?:是|为)?\s*[:：-]?\s*[【\[（(]?\s*${NAME_LABEL}(?:[^【】\[\]（）()，,。；;:：]{1,40}[-—])?(${NAME})${AFTER}`, 'gu');
// "【<site>】的<name>（<phone>）正在为您派件", "【<site>】的<name>正在派件".
const OF_SITE = new RegExp(String.raw`[】\]]\s*的\s*(${NAME})\s*(?:[（(【\[][^（）()【】\[\]]*[)）】\]])?\s*(?:正在|将)`, 'u');
// "<site>的【<name>】（<phone>）正在派件", "【<site>】的【<name>（<phone>）】正在派件".
const OF_SITE_BRACKETED = new RegExp(String.raw`的\s*【\s*(${NAME})\s*(?:[（(][^（）()【】]*[)）]\s*)?】\s*(?:[（(][^（）()]*[)）]\s*)?正在`, 'u');
// "快件交给<name>，正在派送途中（联系电话：<phone>）", "指定：<name>(<phone>)派送".
const HANDED_TO = new RegExp(String.raw`交给\s*(${NAME})\s*[，,]\s*正在派送|指定\s*[:：]\s*(${NAME})\s*(?=[（(][^（）()]*[)）]\s*派送)`, 'u');
// "<site>【<name>,<phone>】正在为您派件", "<site>（<name>，<phone>）正在派件": a name right before a mobile in one bracket.
const BESIDE_PHONE = new RegExp(String.raw`[【\[（(]\s*(?:[^【】\[\]（）()，,。；;:：]{1,40}[-—])?(${NAME})\s*[，,、:：/| ]?\s*(?:电话|手机|联系电话)?\s*[:：]?\s*${MOBILE}`, 'u');
// "the courier is 【<name>，<phone>】", "Courier: <name>, Phone: <phone>".
const ENGLISH = new RegExp(String.raw`\b(?:the\s+)?(?:courier|delivery\s*man|dispatcher|driver)(?:\s*name)?\s*(?:\bis\b|[:：])\s*[【\[（(]?\s*(${NAME})(?=\s*(?:[】\]）)（(\[，,；;。.:：/|]|\+?\d|$))`, 'iu');
// J&T Express in Mexico and Colombia: "El mensajero de J&T Express <name> (<phone>) está en camino …". Some copies have a
// site's code in the name's place ("<town>-DPA.pcp"), and the phone after "contáctanos al" is the help line.
const SPANISH = new RegExp(String.raw`\bmensajero de J&T Express\s+(${NAME})\s*(?:\(\s*(\+?\d[\d -]{6,16}\d)\s*\)\s*)?está en camino`, 'iu');
const SITE_CODE = /\.p(?:cp|dv)\b|\d/iu;
// Words a clause has where a name would stand: what the courier does, a firm, a site, a help line.
const NOT_A_NAME = /[递件送务揽派货]员$|正在|为您|您|派[件送]|配送|揽收|收件|签收|电话|手机|号码|联系|快[件递]|速[递运]|公司|网点|营业|分部|站|中心|专属|客服|热线|投诉|将|已|未|会|请|的|外呼|上门|提货|取[件货]|今日|体温|隐藏|保护|^(?:out|on|is|at|has|will|the|a|phone|tel|mobile|name|delivery|courier)\b|\b(?:express|logistics|delivery)\b/iu;
// The network's own help line, which gives a phone that is no courier's.
const HELP_LINE = /[（(【][^（）()【】]*(?:客服|热线|投诉|物流问题|更快解决)[^（）()【】]*(?:【[^【】]*】[^（）()【】]*)?[)）】]/gu;

// Up to a phone that is the courier's: beside their name, no clause of a branch or a help line between.
const PHONE_AFTER_NAME = new RegExp(String.raw`^(?:(?!${PHONE.source}|[站店厅部]|网点|公司|营业|客服|热线|投诉|branch|office)[^。；;]){0,24}?(${PHONE.source})`, 'iu');
// The phone in the bracket the name opens, in the country's own shape: "【<name>，<phone>】".
const PHONE_IN_BRACKET = /^\s*[，,]\s*(\+?\d[\d ()-]{5,17}\d)\s*[】\]）)]/u;
// "请联系快递员:<phone>", "派件员【<phone>】", "业务员 【***，<phone>】", "配送员为：***, 联系电话：<phone>": the courier's phone without a name.
const PHONE_AFTER_ROLE = new RegExp(String.raw`(?:${ROLE})\s*(?:是|为|电话|手机)?\s*[:：]?\s*[【\[（(]?\s*(?:\*+\s*[，,、:：]?\s*)?(?:(?:联系)?(?:电话|手机)\s*[:：]?\s*)?(${PHONE.source})`, 'u');

/**
 * The courier a sentence about a round names, and their phone. Meant for the couriers' sentences in China, which
 * forwarders copy: "派件员: <name>（<phone>）", "【<site>】的<name>（<phone>）正在为您派件", "快递员【<name>,<phone>】正在为您派送".
 * A phone that follows no courier may be the branch's and is not theirs. J&T Express's sentence in Spanish is read too.
 */
export function namedCourier(sentence: string): NamedCourier {
  const text = sentence.slice(0, 2000).replace(HELP_LINE, ' ');
  const spanish = SPANISH.exec(text);
  if (spanish) {
    const [name, phone] = [spanish[1]!.trim(), spanish[2]];
    return SITE_CODE.test(name) ? {} : { name, ...(phone ? { phone } : {}) };
  }
  for (const pattern of [AFTER_ROLE, OF_SITE, OF_SITE_BRACKETED, HANDED_TO, BESIDE_PHONE, ENGLISH]) {
    for (const match of pattern.global ? text.matchAll(pattern) : [pattern.exec(text)]) {
      const name = (match?.[1] ?? match?.[2])?.trim();
      if (!match || !name || NOT_A_NAME.test(name)) continue;
      const rest = text.slice(match.index + match[0].lastIndexOf(name) + name.length);
      const phone = (PHONE_IN_BRACKET.exec(rest) ?? PHONE_AFTER_NAME.exec(rest))?.[1];
      return { name, ...(phone ? { phone } : {}) };
    }
  }
  const phone = PHONE_AFTER_ROLE.exec(text)?.[1];
  return phone ? { phone } : {};
}

/** The fields of the newest courier with a name, or else with a phone alone; the scans go newest first. */
export function courierFields(couriers: Iterable<NamedCourier | null | undefined>): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  const all = [...couriers];
  const courier = all.find((one) => one?.name) ?? all.find((one) => one?.phone);
  return { ...(courier?.name ? { courier_name: courier.name } : {}), ...(courier?.phone ? { courier_phone: courier.phone } : {}) };
}

// The steps whose sentences name the courier of the round; one assigned to collect the parcel from its sender is nobody the recipient waits for.
const ON_ROUND: ReadonlySet<string> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);

// The steps that move a parcel on from a round, a wait or a signature.
const MOVES: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'customs']);

/**
 * The scans since the parcel last moved, of scans newest first: its round, its wait and its delivery. What lies before
 * a move is an earlier day's, or an earlier leg's: a forwarder's tracker also holds the courier who brought the parcel
 * to its warehouse in China, who signed for it there and the locker it waited in, and none is the recipient's. The
 * arrival at the courier's site that STO files at the round's own second is no move after it.
 */
export function sinceLastMove<T extends CarrierEvent>(events: readonly T[]): readonly T[] {
  const move = events.findIndex((event, index) => {
    const before = events[index + 1];
    const clock = event.time ?? event.local_time;
    const arrival = clock && ON_ROUND.has(before?.stage ?? '') && clock === (before!.time ?? before!.local_time);
    return MOVES.has(event.stage ?? '') && !arrival;
  });
  return move < 0 ? events : events.slice(0, move);
}

/**
 * The scans since the parcel last moved or went out for delivery, of scans newest first: its wait, its collection and
 * its delivery. A point it was taken from again and a signature before a new round are an earlier leg's.
 */
export function sinceLastRound<T extends CarrierEvent>(events: readonly T[]): readonly T[] {
  const leg = sinceLastMove(events);
  const round = leg.findIndex((event) => event.stage === 'out_for_delivery');
  return round < 0 ? leg : leg.slice(0, round);
}

/**
 * The courier the sentences of a parcel's round name, from its scans, newest first, unless the parcel has moved on
 * since. `sentence` gives a scan's own sentence where the adapter shows it cut: the default is the wording kept beside
 * the scan, else the scan's.
 */
export function roundCourierFields(
  events: readonly CarrierEvent[],
  sentence: (event: CarrierEvent) => string | undefined = (event) => event.original_description ?? event.description,
): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  return courierFields(sinceLastMove(events).map((event) => (event.stage && ON_ROUND.has(event.stage) ? namedCourier(sentence(event) ?? '') : null)));
}

/**
 * Whether the courier an answer names is no longer the recipient's: the parcel goes back to its sender, or has moved on
 * since the last round its scans show. Many replies keep the name after either. An answer whose scans show no round says
 * nothing against its courier, and a delivery keeps whoever brought it.
 */
export function courierGone(result: CarrierResult): boolean {
  const events = newestFirst(result.events ?? []);
  const stage = result.current_stage ?? (result.status === 'delivered' ? 'delivered' : undefined);
  if (stage === 'returned' || (events.find((event) => event.stage)?.return_state ?? result.return_state) === 'under_way') return true;
  if (stage === 'delivered') return false;
  const leg = sinceLastMove(events);
  const round = (event: CarrierEvent) => ON_ROUND.has(event.stage ?? '');
  return !leg.some(round) && events.slice(leg.length).some(round);
}
