import { ROLE, roundCourierFields, sinceLastRound } from './courier.js';
import type { CarrierEvent, CarrierResult } from './index.js';

/** The fields that the sentences of couriers in China name people and places for. */
export type RelayedFields = Pick<CarrierResult, 'signed_by' | 'pickup_point' | 'pickup_code' | 'delivery_note' | 'courier_name' | 'courier_phone'>;

const WHO = String.raw`([^，,。；;：:、！!【】\[\]（）()]{1,40})`;
// Who took a delivered parcel, the more explicit wording first.
const SIGNERS = [
  // "签收人：<name>", "签收人是：<name>", "签收人【<name>】", "签收人类型：本人", "代收人：<name>".
  new RegExp(String.raw`(?:签收人|代收人)(?:类型)?\s*(?:(?:是|为)\s*[:：]?|[:：]|(?=[【\[（(]))\s*[【\[（(]?\s*${WHO}`, 'u'),
  // "货物已签收，签收人<name>".
  /已签收\s*[，,；;]\s*签收人\s*(\p{Script=Han}{2,4})\s*$/u,
  // "已妥收【本人签收，<name>】".
  /【[^【】]{0,60}(?:签收|代收)\s*[，,、]\s*([^，,。；;【】]{1,40})】/u,
  // "已签收(丰巢签收)", "代签收（保安/门卫签收）", "已代收【<station>签收】", "已签收【<station>】".
  /签收\s*[（(]\s*([^（）()]{1,40}?)\s*签收\s*[)）]/u, /已(?:代)?(?:签收|代收)\s*【([^【】]{1,60})】/u,
  // "已被【本人】【签收】".
  /已被\s*【([^【】]{1,40})】\s*【?\s*(?:签收|代收)/u,
  // "由<name>签收", "由门卫代收", "由<name>提货签收".
  new RegExp(String.raw`由\s*【?\s*${WHO}】?[。.]?\s*(?:[（(][^（）()]*[)）])?\s*代?(?:签收(?!中)|代收(?!点))`, 'u'),
  // "他人代收：<name>", "已签收：<name>", "已签收,本人签收".
  new RegExp(String.raw`(?:签收|代收)\s*[:：]\s*${WHO}`, 'u'), /已签收\s*[，,]\s*([^，,。；;：:【】（）()]{1,20}?)签收/u,
  // "已投递，收件人:<name>", "收件人:<shop>代收".
  new RegExp(String.raw`(?:已投递\s*[，,]\s*)收件人\s*[:：]\s*${WHO}`, 'u'), new RegExp(String.raw`收件人\s*[:：]\s*${WHO}(?=代收)`, 'u'),
  // "您的快件已派送至本人".
  /派送至(本人)/u,
  // "【<branch>】，<name> 已签收", "快件已被 <name> 签收".
  /】\s*[，,]\s*(\p{Script=Han}{2,4})\s+已签收/u, /已被\s+(\p{Script=Han}{2,4})\s+签收/u,
];
// A signature by the parcel's sender is its return; a word for anyone or no one, a count of pieces, a mark or a picture names nobody.
const NOBODY = /^(?:您的|快件|包裹|货物|邮件|寄件人|发件人|发件方|发货人|商家|卖家|退回|他人|客户|用户|收件人|已|正常|由|凭|入[仓库]|无$|未知|待确认|自提$|全部|详见|共?\s*\d+\s*[件箱票板托包袋]|null$|n\/a$)|派送|派件|图片|照片|\d{7}/iu;

/** Who took a delivered parcel, as a sentence of a courier in China names them: a person, 本人 for the recipient, a desk or a shop. */
export function namedSigner(sentence: string): string {
  for (const pattern of SIGNERS) {
    const name = pattern.exec(sentence.slice(0, 2000))?.[1]?.replace(/\s*(?:提货|代?签收|代收).*$/u, '').replace(/\s*(?:[/／]?\s*(?:电话|手机)|\d[\d*-]{6,}|\s感谢|\s如有).*$/u, '').trim();
    if (name && /\p{L}/u.test(name) && !NOBODY.test(name)) return name;
  }
  return '';
}

const SITE = String.raw`([^【】（）()，,。；;：:]{2,100})`;
// Opening hours or a telephone after a point's name, "(08点00-19点00)", "(服务热线00000000)", and what its brackets hold besides an address.
const HOURS = String.raw`(?:\s*[（(][^（）()]*(?:\d点|热线)[^（）()]*[)）])?`;
const NO_ADDRESS = /电话|手机|联系|\d{7,}|签收|营业时间|取[件货]码|提货码|货架号|^请/u;
// The hours or the code that follow an address: "地址：<address> 取件码：0-0-0000", "(<address>，营业时间…)", "(<address> 08:00-21:00)".
const AFTER_ADDRESS = /[，,]\s*(?:上班|营业).*$|[\s，,；;（(]*(?:营业时间|请?凭?(?:取[件货]码|提货码)|货架号|(?:(?:时间|早上?|上午)\s*[:：]?\s*)?\d{1,2}[:：]\d{2}).*$/u;
/** What stands before them: a short word there is the recipient's name, unless it says a floor, a room or a gate. */
function beforeCode(part: string): string {
  const address = part.replace(AFTER_ADDRESS, '').trim();
  return address !== part.trim() && /^\p{Script=Han}{2,3}(?<![楼室门旁边口侧])$|尾号|(?:先生|女士)$/u.test(address) ? '' : address;
}
// The station, shop or locker that holds a parcel, then the address the wording gives with it.
const POINTS = [
  // "已暂存至<station>(<hours>)(<address>)，请及时领取", "已存放至【<point>】，请您及时取件", "已存入【<point>】，地址：【<address>】".
  new RegExp(String.raw`(?:(?:暂存|存放)[至到在于]|存入)\s*【?\s*${SITE}】?${HOURS}(?:\s*[（(]([^（）()]{2,160})[)）])?`, 'u'),
  // "已由<station>(<address>)暂存".
  new RegExp(String.raw`由\s*${SITE}(?:[（(]([^（）()]{2,160})[)）])?\s*暂存`, 'u'),
  // "已交接给顺丰合作点(<shop>，联系电话：…，地址：<address>）".
  new RegExp(String.raw`合作点\s*[（(]\s*${SITE}`, 'u'),
  // "送达【<station>】暂放，【取件地址：<address>】", "已派送至【<shop>】，自提点电话:…，请您凭取件码领取".
  /(?:到达|送达|派送|投递)至?\s*【([^【】]{2,100})】(?=.*(?:自提|暂放|取件|领取))/u,
  // "已在 丰巢 的【<locker>】暂放", "签收人在【<station>】取件", "收件人凭取件码在【<station>(<address>)】领取".
  new RegExp(String.raw`在[^，,。；;【】]{0,20}【([^【】（）()，,]{2,100})${HOURS}(?:[（(]([^【】]{2,160})[)）])?[^【】]*】\s*(?:暂放|取件|领取)`, 'u'),
  // "已到达[代收点](<shop>)<address>，请及时取件", "收件人在[代收点](<shop>)取件".
  /\[[^[\]]{1,40}\]\s*[（(]([^（）()]{2,120})[)）]\s*([^，,。；;]{0,160}?)(?:[，,]\s*请您?及时取件|取件)/u,
  /已到达\s*\[([^[\]]{2,40})\]\s*([^（()），,。；;]{0,160}?)[，,]\s*请您?及时取件/u,
];
const ADDRESS = /地址\s*(?:[:：]\s*【?|【)\s*([^，,。；;【】（）()]{2,160})/u;
// What a courier calls any point, which names none.
const UNNAMED = /^(?:快递)?(?:代收点|自提点|快递柜|智能柜|驿站|寄存点|合作点|柜)$/u;
// "由兔兔快递员<name>送达代收点暂存" tells who brought it there and names no point, nor does "已存放至收件人家中".
const BROUGHT = new RegExp(`${ROLE}|送[达至到]|收件人|本人`, 'u');
/** The recipient's own door, room, or shoe, meter or fire cabinet (鞋柜, 表柜, 消防柜) is no point: "快件已暂存至<building>501室门口鞋柜". */
const DOOR = /(?:(?:门口|门前|门外|[鞋表防]柜|门口柜|柜子|[表奶]箱|[0-9A-Z]室|消[防火]栓)[里内上]?)$/u;
// A station, a shop or a courier's locker can stand in such a room or by such a gate.
const HOLDER = /驿站|超市|便[利民]店|快递|丰巢|菜鸟|自提柜|智能柜|速递易|服务[站点]|(?:代收|自提|合作|代理|寄存)点/u;
export const atTheDoor = (name: string): boolean => DOOR.test(name) && !HOLDER.test(name);

/** The station, shop or locker that holds a parcel, or that it was collected from, then its address on the next line where the wording gives one. */
export function holdingPoint(sentence: string): string {
  const text = sentence.slice(0, 2000);
  for (const pattern of POINTS) {
    const match = pattern.exec(text);
    const name = match?.[1]!.replace(/[（(，,]?\s*(?:联系|自提点)?(?:电话|手机).*$/u, '').replace(/\s*如有.*$/u, '').trim();
    if (!name || UNNAMED.test(name) || BROUGHT.test(name) || atTheDoor(name) || !/\p{L}/u.test(name)) continue;
    const address = [match![2], ADDRESS.exec(text)?.[1]].map((part) => beforeCode(part ?? '')).find((part) => part && !NO_ADDRESS.test(part)) ?? '';
    // Of a name and an address where one only lengthens the other, the longer stands for both.
    return address.startsWith(name) ? address : [name, name.startsWith(address) ? '' : address].filter(Boolean).join('\n');
  }
  return '';
}

// Where a courier left a delivered parcel: "派送成功（家门口）", "快件已放在（门卫）", "已由【家门口】 收取", "已送达至【店里】".
const LEFT_AT = [/派送成功\s*[（(]\s*([^（）()]{1,60})[)）]/u, /已放在\s*[（(【]?\s*([^（）()【】，,。；;]{1,60})/u,
  /已由\s*【([^【】]{1,40})】\s*收取/u, /已送达(?:至|给)?\s*【([^【】]{1,40})】/u, /(协议信箱\s*[:：]\s*[^，,。；;]{1,40})/u];

/** Where the courier left a delivered parcel, as the sentence says it: a door, a guard's desk, an agreed box. */
export function leftAt(sentence: string): string {
  return LEFT_AT.map((pattern) => pattern.exec(sentence.slice(0, 2000))?.[1]!.trim()).find((spot) => spot && /\p{L}/u.test(spot) && !NO_ADDRESS.test(spot)) ?? '';
}

const PICKUP_CODE = /(?:取[件货]|提货)码\s*(?:是|为|[:：])\s*([0-9A-Za-z][0-9A-Za-z-]{2,31})/u;

/**
 * What the sentences of a courier in China say of a parcel's delivery, from its scans since it last moved or went out, newest first:
 * the courier of the round with their phone, and by the parcel's current stage who took it, where it was left, or the
 * point it waits at with its code. Forwarders copy these sentences into their own trackers; `sentence` gives a scan's whole one where
 * the adapter shows it cut.
 */
export function relayedFields(
  events: readonly CarrierEvent[],
  stage: string | undefined,
  sentence: (event: CarrierEvent) => string | undefined = (event) => event.original_description ?? event.description,
): RelayedFields {
  const leg = sinceLastRound(events);
  const all = (stages: readonly string[], read: (text: string) => string) => leg
    .map((event) => (event.stage && stages.includes(event.stage) ? read(sentence(event) ?? '') : '')).filter(Boolean);
  const first = (stages: readonly string[], read: (text: string) => string) => all(stages, read)[0] ?? '';
  const delivered = stage === 'delivered';
  const waiting = stage === 'ready_for_pickup';
  const signer = delivered ? first(['delivered'], namedSigner) : '';
  const note = delivered ? first(['delivered'], leftAt) : '';
  // The scan of the collection names the point alone where the one of its arrival gives its address too.
  const points = delivered || waiting ? all(['delivered', 'ready_for_pickup'], holdingPoint) : [];
  const point = points.find((one) => one.startsWith(`${points[0]}\n`)) ?? points[0];
  const code = waiting ? first(['ready_for_pickup'], (text) => PICKUP_CODE.exec(text)?.[1] ?? '') : '';
  return { ...(signer ? { signed_by: signer } : {}), ...(point ? { pickup_point: point } : {}), ...(code ? { pickup_code: code } : {}),
    ...(note ? { delivery_note: note } : {}),
    // The round of a parcel that went back is its sender's.
    ...(events.some((event) => event.stage === 'returned') ? {} : roundCourierFields(events, sentence)) };
}
