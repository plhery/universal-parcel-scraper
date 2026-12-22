// The website's expanded description, which 17TRACK relays in place of the short label: the
// scan's own clause, then who collected or delivers the parcel with their phone,
// "揽收人: <name>（<phone>）", and YTO's hotline in brackets, "【物流问题请致电（专属热线:<number>）更快解决】".
const HOTLINE = /【[^【】]*(?:物流问题|专属热线|更快解决)[^【】]*】/gu;
// A clause or bracket that gives a courier, a signer, a phone, a hotline or a complaint line, as
// relayed Chinese post scans are read.
const CONTACT = /电话|手机|致电|联系|电联|热线|投诉|呼叫|姓名|司机|(?:揽收|揽件|揽投|收件|取件|派件|派送|收派|配送|投递|签收|快递|业务)[人员]|(?<![A-Z\d])\d{5,}/i;

/** A YTO scan's expanded description as YTO words it, without its hotline. */
export function ytoRelayedWording(description: string): string {
  return description.replace(HOTLINE, '').replace(/\s+/gu, ' ').trim();
}

/**
 * A YTO scan's expanded description without the courier's name and phone: its clauses up to the
 * first that names a contact, without a bracket that gives one. Empty when the first does. It words
 * a scan sent without a label, and the rows stored in these words are found by it.
 */
export function withoutYtoContacts(description: string): string {
  const text = description.replace(/【([^【】]*)】/gu, (whole, inner: string) => (CONTACT.test(inner) ? '' : whole));
  const kept: string[] = [];
  for (const clause of text.split(/(?<=[，,。；;！!？?])/u)) {
    if (CONTACT.test(clause)) break;
    kept.push(clause);
  }
  return kept.join('').replace(/\s+/gu, ' ').trim().replace(/[\s,，;；:：]+$/u, '');
}

// The courier a round's description names, "派件员: <name>（<phone>）" or "快递员<name>正在派件 <phone>", and their phone.
const COURIER = /(?:派件|派送|配送|快递|业务)[人员]\s*[:：]?\s*[【（(]?\s*(?!正在|将|会|已)(\p{Script=Han}{2,4}?|[\p{Script=Latin}][\p{Script=Latin} .'’-]{1,40}?)\s*(?=[】）)（(，,。；;\d]|正在|将|电话|手机|联系|$)/u;
const PHONE = /(?<![\dA-Z])(?:1\d{10}|0\d{2,3}-?\d{7,8})(?!\d)/iu;

/** The courier's name and phone, as a round's description gives them. */
export function ytoCourier(description: string): string {
  const text = description.replace(HOTLINE, '');
  return [COURIER.exec(text)?.[1]?.trim(), PHONE.exec(text)?.[0]].filter(Boolean).join(', ');
}

/** Who took a delivered parcel, "签收人: <name>" or "收件人: <name>"; "退回" there is the parcel going back. */
export function ytoSigner(description: string): string {
  const signer = /(?:签收人|收件人)\s*[:：]\s*([^，,。；;、！!【】（）()]{1,60})/u.exec(description)?.[1]!.trim() ?? '';
  return /^(?:退回|(?:已|正常)?签收)$/u.test(signer) ? '' : signer;
}

/** The station, shop or locker a parcel waits at: "您的快件已存放至【<point>】，请您及时取件", "快件已到代收点 <point>". */
export function ytoPickupPoint(description: string): string {
  return (/存放[至在于]\s*【([^【】]{1,120})】/u.exec(description) ?? /已到(?:达)?代收点\s*[:：【]?\s*([^【】，,。；;]{1,120})/u.exec(description))?.[1]!.trim() ?? '';
}

// An overseas centre's scan names the centre before its label: "<centre>,已收入".
const OVERSEAS = /^([^,，【】]{1,100})[,，]([^,，【】]{1,60})$/u;

// The city a parcel passes through on its way between centres, "快件途径<city>" (code 123), as YTO writes 途经.
const PASSING = /^快件途[径经]【?([^【】，,。；;\s]{1,40})】?[。.]?$/u;

/**
 * The place a transit scan's description names first, "您的快件已经到达【<place>】…" or
 * "您的快件离开【<place>】，已发往【…】", the city "快件途径<city>" names, or, on an overseas
 * centre's scan, the centre "<centre>,<label>" names, for a scan the feed sends without its place.
 */
export function ytoDescribedPlace(description: string, overseas = false): string | undefined {
  const text = description.trim();
  const place = (/^您的快件(?:已经)?(?:到达|离开)【([^【】]{1,100})】/u.exec(text) ?? PASSING.exec(text)
    ?? (overseas ? overseasScan(text) : null))?.[1]?.trim();
  return place && !CONTACT.test(place) ? place : undefined;
}

/**
 * The label of an overseas centre's scan the feed sends without one: what its description,
 * "<centre>,<label>", gives after the centre, or else the description's clauses before a contact,
 * and the whole of one that opens with a contact.
 */
export function ytoOverseasLabel(description: string): string {
  return overseasScan(description.trim())?.[2]?.trim() ?? (withoutYtoContacts(description) || ytoRelayedWording(description));
}

/** Whether an overseas centre's description is only "<centre>,<label>", which its scan's place and label hold. */
export function ytoOverseasPair(description: string): boolean {
  const scan = overseasScan(description.trim());
  return scan !== null && !CONTACT.test(scan[1]!);
}

function overseasScan(text: string): RegExpExecArray | null {
  const scan = OVERSEAS.exec(text);
  return scan && !CONTACT.test(scan[2]!) ? scan : null;
}
