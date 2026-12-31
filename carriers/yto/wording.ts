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

// The site and courier a round's description opens with, "【<site>】的<name>（<phone>）正在为您派件", which then says what the couriers' own numbers look like.
const ROUND = /^【([^【】]{1,100})】的?\s*[^【】（）()，,。\d]{1,40}?\s*[（(][^（）()]*[）)]\s*正在为您派件/u;

/** Who took a delivered parcel, "签收人: <name>" or "收件人: <name>"; "退回" there is the parcel going back. */
export function ytoSigner(description: string): string {
  const signer = /(?:签收人|收件人)\s*[:：]\s*([^，,。；;、！!【】（）()]{1,60})/u.exec(description)?.[1]!.trim() ?? '';
  return /^(?:退回|(?:已|正常)?签收)$/u.test(signer) ? '' : signer;
}

// The station, shop or locker a parcel waits at, as its scans' descriptions name it: "您的快件已存放至【<point>】，请您及时取件",
// "快件已到代收点 <point>".
const POINTS = [/存放[至在于]\s*【([^【】]{1,120})】/u, /已到(?:达)?代收点\s*[:：【]?\s*([^】，,。；;]{1,120})/u];
// "您的快件已到达[代收点](<shop>)<address>，请及时取件", "您的快件已到达[妈妈驿站]<address>，请您及时取件": the kind of point or its
// chain, the shop, then where it is, which a shop also words as an errand, "请到<point>取件".
const POINT_AND_ADDRESS = /已到达\s*\[([^[\]]{1,40})\]\s*(?:[(（]([^()（）]{1,120})[)）])?\s*([^。；;]{0,160}?)[，,]\s*请您?及时取件/u;
// Where it was collected, in its delivery's description: "您的快件已领取，收件人在[<point>]取件（凭取件码领取）", or
// "您的快件已投递，收件人在[<point>]取件（凭取件码签收）".
const COLLECTED_AT = /已(?:领取|投递)[，,]\s*收件人在\s*\[([^[\]]{1,120})\]\s*取件/u;
/** What YTO calls any point that keeps parcels, which names none. */
const UNNAMED = /^(?:代收点|快递柜|驿站|自提点)$/u;

/** The station, shop or locker a waiting parcel's description names, then its address on the next line where it gives one. */
export function ytoPickupPoint(description: string): string {
  const [, kind = '', shop = '', where = ''] = (POINT_AND_ADDRESS.exec(description) ?? []).map((part) => (part ?? '').trim());
  if (kind) {
    const name = shop || (UNNAMED.test(kind) ? '' : kind);
    const address = where.replace(/^(?:请到|快递到达|快件已到达?)\s*/u, '').replace(/取件$/u, '').trim();
    return [name, address === name ? '' : address].filter(Boolean).join('\n');
  }
  return POINTS.map((point) => point.exec(description)?.[1]!.trim()).find(Boolean) ?? '';
}

/** Where a delivered parcel was collected, when its description names the point rather than its kind. */
export function ytoCollectedAt(description: string): string {
  const point = COLLECTED_AT.exec(description)?.[1]!.trim() ?? '';
  return UNNAMED.test(point) ? '' : point;
}

/** A warehouse checking in a parcel addressed to it, "您的包裹已到达【<warehouse>】，仓库正在验收中": nobody has to fetch it. */
export function ytoAtWarehouse(description: string): boolean {
  return /仓库\s*(?:正在)?验收/u.test(description);
}

/**
 * A forwarder's warehouse done with that check-in, "您的包裹【<warehouse>】已验收成功，将由集运仓换单发往目的地", or a transit warehouse
 * of a marketplace ("中转仓"): it relabels the parcel and sends it on. Empty for any other sentence, else its clause that says so.
 */
export function ytoSentOnClause(description: string): string {
  const warehouse = /已验收成功[，,]\s*将由(集运仓|中转仓)换单发往目的地/u.exec(description)?.[1];
  return warehouse ? `已验收成功，将由${warehouse}换单发往目的地` : '';
}

/** A parcel brought to such a transit warehouse, "您的包裹已送达【<warehouse>】，将由中转仓换单发往目的地": nobody has to fetch it either. */
export function ytoAtTransitWarehouse(description: string): boolean {
  return /已送达【[^【】]{1,100}】[，,]\s*将由中转仓换单发往目的地/u.test(description);
}

/** A pickup station that brings the parcel to the door itself: "您好，快件已到达[<chain>](<shop>)，站点已安排…送货上门，快件…派送中". */
export function ytoStationDelivers(description: string): boolean {
  return /站点已安排[^，,。；;]{0,20}送货上门/u.test(description);
}

// An overseas centre's scan names the centre before its label: "<centre>,已收入".
const OVERSEAS = /^([^,，【】]{1,100})[,，]([^,，【】]{1,60})$/u;

// The city a parcel passes through on its way between centres, "快件途径<city>" (code 123), as YTO writes 途经.
const PASSING = /^快件途[径经]【?([^【】，,。；;\s]{1,40})】?[。.]?$/u;

/**
 * The place a scan's description names first, "您的快件已经到达【<place>】…", "您的快件离开【<place>】，已发往【…】",
 * "您的快件在【<place>】已揽收…" or a round's "【<place>】的<name>（<phone>）正在为您派件", the city "快件途径<city>" names,
 * or, on an overseas centre's scan, the centre "<centre>,<label>" names, for a scan the feed sends without its place.
 */
export function ytoDescribedPlace(description: string, overseas = false): string | undefined {
  const text = description.trim();
  const place = (/^您的快件(?:已经)?(?:到达|离开)【([^【】]{1,100})】/u.exec(text) ?? /^您的快件在【([^【】]{1,100})】已揽收/u.exec(text)
    ?? ROUND.exec(text) ?? PASSING.exec(text)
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
