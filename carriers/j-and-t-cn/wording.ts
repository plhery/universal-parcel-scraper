/**
 * J&T Express China's scan sentences (`customerTracking`). A scan shows its sentence without the
 * line that sends to customer service and the courtesy. The forms the tracker writes are also
 * known by their own words: the first hub or site a form names in 【】 is where the scan was made,
 * and its words alone, without the people, stations and phones, stage a scan without a status.
 */

// "（物流问题无需找商家或平台，请联系专属客服电话：【…】，更快解决！）", ",物流问题请联系：…为您解决".
const CUSTOMER_SERVICE = /[，,]?\s*(?:[（(]\s*物流问题[^（）()]*[）)]|物流问题[^（）()。]*?为您(?:解决|处理))/gu;
// "感谢使用极兔速递，期待下次为您服务！", "极兔速递全程守护，让每一份期待安心抵达。"
const COURTESY = /(?:感谢使用极兔速递|极兔速递全程守护)[^。！!]*[。！!]?/gu;

/** A scan's sentence without its customer-service line and courtesy. */
export function jAndTCnShown(sentence: string): string {
  return sentence.replace(CUSTOMER_SERVICE, '').replace(COURTESY, '').trim();
}

/** Who a delivery's sentence says signed for the parcel: "您的快件已送达，签收人：…". */
export function jAndTCnSigner(sentence: string): string {
  return /签收人\s*[:：](?!\s*(?:已|正常)?签收)\s*([^，,。；;、！!【】（）()]{1,40})/u.exec(sentence)?.[1]!.trim() ?? '';
}

/** The recipient a delivery's sentence names: "包裹已按址投递！收件人是…". */
export function jAndTCnReceiver(sentence: string): string {
  return /收件人是\s*([^，,。；;、！!【】（）()]{1,40})/u.exec(sentence)?.[1]!.trim() ?? '';
}

// A pickup point keeping the parcel: "您的快件已暂存于【…】", "…送达菜鸟驿站暂存", "…暂由【…】为您代为保管".
const POINTS = [/^您的快件已暂存于【([^【】]{1,100})】/u, /^快件已由兔兔快递员[^，,。；;！!]{0,40}?送达([^，,。；;！!]{1,20}?)暂存/u,
  /^您的包裹已等候多时，暂由【([^【】]{1,100})】/u];

/** What J&T calls any point that keeps parcels, which names none without its address. */
const UNNAMED = /^(?:代收点|驿站|快递柜|智能柜|自提柜|自提点)$/u;

// Its address: "取件地址:<address>", or a reminder's "记得早点来【<address>】取它回家吧".
const ADDRESSES = [/取件地址\s*[:：]\s*([^，,。；;]{2,120})/u, /记得早点来\s*【([^【】]{2,120})】\s*取/u];

/** The pickup point a sentence says keeps the parcel: its name, then its address when the sentence gives one. */
export function jAndTCnPickupPoint(sentence: string): string {
  const name = POINTS.map((pattern) => pattern.exec(sentence.trim())?.[1]!.trim()).find(Boolean);
  const address = ADDRESSES.map((pattern) => pattern.exec(sentence)?.[1]!.trim()).find(Boolean)?.replace(/^【([^【】]*)】$/u, '$1');
  return name && (address || !UNNAMED.test(name)) ? [name, address === name ? '' : address].filter(Boolean).join('\n') : '';
}

/** A delivery at a transit warehouse that puts a new waybill on the parcel and sends it on to its destination. */
const SENT_ON = /^您的包裹已送达(?:【[^【】]{1,100}】|中转仓)[，,]\s*将由中转仓换单发往目的地/u;

/** Whether a scan's sentence says the parcel goes on from a transit warehouse, whatever status the page heads it with. */
export function jAndTCnSentOn(sentence: string): boolean {
  return SENT_ON.test(sentence.trim());
}

/** A hub or site's name: no brackets and no run of three digits, as a phone or an address has. */
const SITE = String.raw`【([^【】]{1,60})】`;
const SITE_NAME = /^(?!.*\d{3})[^【】]{1,60}$/u;
/** The city some outlets write in brackets of its own ahead of the sentence: "【样本市】快件到达【…】". */
const CITY = String.raw`(?:【[^【】]{1,20}】\s*)`;
// The pickup points a courier leaves a parcel at, by kind, longest first: a form's own words name a point by the kind
// its name ends with, or else as a pickup point (代收点).
const PICKUP_KINDS = ['京东快递柜', '丰巢快递柜', '丰巢智能柜', '菜鸟驿站', '妈妈驿站', '快宝驿站', '中邮驿站', '兔喜生活', '熊猫快收', '近邻宝',
  '快递柜', '智能柜', '代收点', '丰巢', '兔喜', '驿站'];

function pickupKind(name: string): string {
  const point = name.trim();
  return PICKUP_KINDS.find((kind) => point.endsWith(kind)) ?? '代收点';
}

// Each form's pattern, its words rebuilt from a match, and the groups that are hubs or sites, the scan's own first.
type Form = { pattern: RegExp; words: (match: RegExpExecArray) => string; sites?: readonly number[] };

const FORMS: readonly Form[] = [
  // Left a hub or site for the next: "您的快件已离开【…】，正发往【…】", "快件离开【…】已发往【…】".
  { pattern: new RegExp(String.raw`^(您的快件已离开|快件离开)${SITE}([，,]?)\s*(正|已)?发往${SITE}`, 'u'),
    words: (m) => `${m[1]}【${m[2]}】${m[3] ? '，' : ''}${m[4] ?? ''}发往【${m[5]}】`, sites: [2, 5] },
  { pattern: new RegExp(String.raw`^${CITY}?快件(已)?到达${SITE}`, 'u'), words: (m) => `快件${m[1] ?? ''}到达【${m[2]}】`, sites: [2] },
  { pattern: new RegExp(String.raw`^您的快件已抵达${SITE}[，,](正在积极为您安排派送|正在分拣处理中[，,]即将发往下一站)`, 'u'),
    words: (m) => `您的快件已抵达【${m[1]}】，${m[2]!.replace(',', '，')}`, sites: [1] },
  { pattern: new RegExp(String.raw`^您的快件在${SITE}已揽收`, 'u'), words: (m) => `您的快件在【${m[1]}】已揽收`, sites: [1] },
  { pattern: new RegExp(String.raw`^快件在${SITE}(二次)?安检已通过`, 'u'), words: (m) => `快件在【${m[1]}】${m[2] ?? ''}安检已通过`, sites: [1] },
  // A site's courier, whom the sentence names, on the round or collecting the parcel.
  { pattern: new RegExp(String.raw`^${SITE}的(兔兔)?快递员[^。；;！!]{0,60}?正在为您(派送|派件)`, 'u'),
    words: (m) => `【${m[1]}】的${m[2] ?? ''}快递员正在为您${m[3]}`, sites: [1] },
  { pattern: new RegExp(String.raw`^${CITY}${SITE}的\s*【[^【】]{1,60}】\s*正在派件`, 'u'), words: (m) => `【${m[1]}】的快递员正在派件`, sites: [1] },
  { pattern: new RegExp(String.raw`^${SITE}的[^，,。；;！!]{0,60}?已(取件|揽收|揽件)`, 'u'), words: (m) => `【${m[1]}】已${m[2]}`, sites: [1] },
  // A pickup point keeping the parcel, giving it to its recipient or back to the courier for a new round.
  { pattern: /^您的快件已暂存于【([^【】]{1,100})】/u, words: (m) => `您的快件已暂存于${pickupKind(m[1]!)}，请凭取件码及时领取` },
  { pattern: /^快件已由兔兔快递员[^，,。；;！!]{0,40}?送达([^，,。；;！!]{1,20}?)暂存/u,
    words: (m) => `快件已由兔兔快递员送达${pickupKind(m[1]!)}暂存，请及时取件` },
  { pattern: /^您的包裹已等候多时，暂由【([^【】]{1,100})】为您代为保管/u, words: (m) => `您的包裹已等候多时，暂由${pickupKind(m[1]!)}为您代为保管` },
  { pattern: /^您的快件已从【([^【】]{1,100})】取出[（(]凭取件码[)）]/u, words: (m) => `您的快件已从${pickupKind(m[1]!)}取出（凭取件码）` },
  { pattern: /^您的包裹已从【([^【】]{1,100})】重新取出/u, words: (m) => `您的包裹已从${pickupKind(m[1]!)}重新取出，兔兔快递员将继续为您派件` },
  { pattern: /^您的快件驿站即将为您送货上门/u, words: () => '您的快件驿站即将为您送货上门' },
  { pattern: SENT_ON, words: () => '您的包裹已送达中转仓，将由中转仓换单发往目的地' },
  // Delivered.
  { pattern: /^(您的快件已送达|您的快件已签收|快件已签收)(?=[，,。！!]|$)/u, words: (m) => m[1]! },
  { pattern: /^包裹已签收[！!]?[（(]凭取件码[)）]/u, words: () => '包裹已签收！（凭取件码）' },
  { pattern: /^包裹已按址投递(?=[！!，,。]|$)/u, words: () => '包裹已按址投递！' },
];

/**
 * The words of a scan's sentence in a known form, with the hub or site it names first as its place, or
 * null for a sentence in no known form or naming a hub as no hub is named.
 */
export function jAndTCnSentence(sentence: string): { words: string; location?: string } | null {
  const text = sentence.trim();
  for (const form of FORMS) {
    const match = form.pattern.exec(text);
    if (!match) continue;
    const sites = (form.sites ?? []).map((group) => match[group]!.trim());
    if (sites.some((site) => !SITE_NAME.test(site))) return null;
    for (const group of form.sites ?? []) match[group] = match[group]!.trim();
    return { words: form.words(match), ...(sites[0] ? { location: sites[0] } : {}) };
  }
  return null;
}
