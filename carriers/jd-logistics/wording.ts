import { clean } from '../../core/transport/text.js';

/**
 * JD's out-for-delivery wording names the courier and gives their phone in
 * brackets: "the courier is 【name，phone】,". A scan shows the clause; the
 * step it words is read without it.
 */
const COURIER_CONTACT = /\s*the courier is\s*【[^】]*】\s*,?/i;

export function withoutCourierContact(text: string): string {
  return text.replace(COURIER_CONTACT, '').replace(/\s+/g, ' ').trim();
}

/**
 * JD's departure from its warehouse ends with the last-mile partner's number:
 * "Departed from Warehouse.Tracking no GFUS…". The number belongs to the
 * hand-off, not the wording.
 */
const PARTNER_NUMBER = /\s*Tracking\s+no\b\.?\s*[:：]?\s*([A-Za-z0-9]{6,40})\s*\.?\s*$/i;

/** The partner's number a scan's wording ends with, or undefined. */
export function partnerNumber(text: string): string | undefined {
  const number = PARTNER_NUMBER.exec(text)?.[1]?.toUpperCase();
  return number && /\d/.test(number) ? number : undefined;
}

/** The scan's wording without the partner's number it ends with. */
export function withoutPartnerNumber(text: string): string {
  return partnerNumber(text) ? text.replace(PARTNER_NUMBER, '').trim() : text;
}

/** The step a scan words: no courier's contact, no partner's number. */
export function scanWording(text: string): string {
  return withoutPartnerNumber(withoutCourierContact(text));
}

/** The place or person a domestic delivery was handed to ("已送达至【…】"): a locker, a place or a person. */
const DELIVERY_PLACE = /(已送达)(?:至|给)?【[^】]{0,40}】/u;

export function withoutDeliveryPlace(text: string): string {
  return text.replace(DELIVERY_PLACE, '$1');
}

const COURIER_ROLE = '快递员|京东小哥|快递小哥|揽收员|配送员';
/**
 * Status phrases that name a role, never the person, and run on past a word the contact cut stops at.
 * The step of a scan that opens with one is that phrase alone, without the person's name, and nothing after it.
 */
const ROLE_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  // "您的快件将由快递员<name>上门取件，联系电话：<phone>": a courier is assigned to collect the parcel, or fresh goods ("您的生鲜快件将由…").
  [new RegExp(`^(您的(?:生鲜|医药冷链)?快件将由)(${COURIER_ROLE})[^，,。；;：:（(）)【】\\s]{0,16}?(上门取件|上门揽收|揽收|取件)`, 'u'), '$1$2$3'],
  // "您的快件已转由快递员<name>，联系电话：<phone>，营业部电话：<phone>": the collection is passed on to another courier.
  [new RegExp(`^(您的(?:生鲜|医药冷链)?快件已转由)(${COURIER_ROLE})`, 'u'), '$1$2'],
  // "已与收件人约定新的派送时间（<date> <time>），待再次派送，快递员电话：<phone>": a round agreed with the recipient.
  [/^(已与收件人约定(?:新|好|了)?的派送时间)([（(]\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?(?: ?[-~至] ?\d{2}:\d{2})?[）)])?(，待再次派送)?/u, '$1$2$3'],
  // "快递员未成功联系上寄件人，预计下次取件时间：<date> <time>-<time>，快递员电话：<phone>": the courier could not reach the sender.
  [/^(快递员未成功联系上寄件人)([，,]预计下次取件时间[：:]\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?:-\d{2}:\d{2})?)?)?/u, '$1$2'],
  // "收件人地址休假停止办公，预计下次派送时间：<date> <time>，快递员：<name>，联系电话：<phone>": the address is closed for a holiday.
  [/^(收件人地址休假停止办公)([，,]预计下次派送时间[：:]\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?)?/u, '$1$2'],
];

/** The step a domestic sentence words, without the part naming a courier, contact or recipient: it stages the scan. */
export function jdDomesticWording(raw: unknown): string {
  const text = withoutDeliveryPlace(withoutCourierContact(clean(raw, 2000)))
    .replace(/由[^，。；;]{1,100}签收/gu, '签收')
    .replace(/((?:已|成功)签收)[，,。；;].*$/u, '$1');
  for (const [phrase, replacement] of ROLE_PHRASES) {
    const match = phrase.exec(text);
    if (match) return match[0].replace(phrase, replacement);
  }
  const contact = /配送员|快递员|揽收员|京东小哥|快递小哥|签收人|收件人|联系电话|联系方式|手机号码?|电话(?:号码?)?|signed(?: for)? by|recipient(?: name)?\s*:|courier(?: name| phone)?\s*:/iu.exec(text);
  const head = (contact ? text.slice(0, contact.index) : text).replace(/[\s，,；;。:：（(【]+$/u, '').trim();
  if (head) return head;
  // A courier-first sentence can still contain one unambiguous status phrase.
  // Keep that phrase, never the group's current status for an older row.
  return /正在(?:为您)?(?:派送|配送)|派送失败|已揽收|揽收成功|已取件|取件成功|已退回|退回成功/u.exec(text)?.[0] ?? '';
}

// The sender's address, on the courier assigned to collect the parcel: "您的快件将由快递员<name>上门取件，取件地址：…".
const COLLECTION_ADDRESS = /(?<=上门取件|揽收|取件)([^。；;]*?)[，,]?\s*取件地址\s*[:：][^，,。；;（()）]*/u;
// JD's notice about hidden numbers and its thanks.
const COURTESY = /京东已开启[“"]?号码保护[^！!。]*[！!。]?|[，,]?\s*感谢您?(?:的(?:信任|支持)|(?:使用|选择)京东[^，,。！!；;]*)(?:[，,]\s*期待[^。！!；;]*)?[。！!]?/gu;

/** A domestic sentence as JD words it, with the courier, who took the parcel and the place it was handed over. */
export function jdDomesticShown(raw: unknown): string {
  return clean(clean(raw, 2000).replace(COURTESY, '').replace(COLLECTION_ADDRESS, '$1'), 1000).replace(/[\s，,；;。:：]+$/u, '');
}

/**
 * Where a domestic sentence says the parcel is: the site it reached or left, the station that collected it, the town the line haul
 * is passing, or the one ahead of a cross-border step ("[样本市]包裹清关中"). Not the next stop, a flight, a hand-over or JD's own
 * line (京东专线).
 */
const AT_SITE = /^(?:您的(?:生鲜|医药冷链)?快件已?(?:到达|离开|由(?=【[^【】]{1,59}[站部场]】揽收完成))|正在长途运输中[，,]\s*当前位于)\s*【(?!京东专线】)([^【】]{2,60})】|^\[(\p{Script=Han}{2,20})\]\s*包裹/u;

export function jdDomesticSite(sentence: string): string {
  const [, site, town] = AT_SITE.exec(sentence) ?? [];
  return (site ?? town ?? '').trim();
}

const PERSON = String.raw`([^，,。；;、！!【】（）()]{1,40})`;
const SIGNER = [new RegExp(String.raw`签收人\s*[:：](?!\s*(?:已|正常)?签收)\s*${PERSON}`, 'u'), new RegExp(String.raw`由【?${PERSON}】?\s*签收`, 'u'),
  /\bsigned(?: for)? by\s*:?\s*([^,，.。;；]{1,60})/iu];
const RECEIVER = [new RegExp(String.raw`收件人\s*[:：]\s*${PERSON}`, 'u'), /\brecipient(?: name)?\s*:\s*([^,，.。;；]{1,60})/iu];

/** Who signed, the recipient and the delivery address (派送地址) a domestic sentence names. */
export function jdDomesticNames(sentence: string): { signer: string; receiver: string; address: string } {
  const first = (patterns: readonly RegExp[]) => patterns.map((pattern) => pattern.exec(sentence)?.[1]!.trim()).find(Boolean) ?? '';
  return { signer: first(SIGNER), receiver: first(RECEIVER), address: first([/派送地址\s*[:：]\s*([^，,。；;【】]{2,160})/u]) };
}
