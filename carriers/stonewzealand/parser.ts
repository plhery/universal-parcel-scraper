import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseGinfo, type GinfoRowText, type GinfoRowZone, type GinfoTenant } from '../hgd/ginfo.js';
import { statusMap, stonewzealandStage } from './status.js';

export const PROVIDER = 'Stone New Zealand';
export const CARRIER = 'stonewzealand';
/** Stone New Zealand's tracking server, where its site's form posts. */
export const STONEWZEALAND_API = 'http://www.stonewzealand.com/cgi-bin/GInfo.dll';
/** The site whose tracking form opens the server's page. */
export const STONEWZEALAND_SITE = 'http://www.stonewzealand.com/';
// ST and eleven digits on the samples; the server keeps the waybills of the networks it hands parcels to too.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
const CHINA = 'Asia/Shanghai';
// The rows Stone New Zealand writes itself name the country alone; the courier's rows in China name a facility.
const OWN_PLACES = new Set(['新西兰', '中国']);
const ROLE = '快递员|快递小哥|派送员|派件员|派件人|投递员|收派员|配送员|业务员|揽收员|揽件员|揽收人|揽件人|收件员|取件员|司机';
const PHONE = String.raw`(?:\+?86[- ]?)?(?:1[3-9]\d{9}|0\d{2,3}-?\d{7,8})`;
// A courier named after their role, before a phone in brackets, a space or the round:
// "快递员 <name>(<mobile>)", "揽收人: <name>（<mobile>）", "快递员<name>正在为您派送".
const ROLE_PERSON = new RegExp(String.raw`(${ROLE})(?:\s*[:：]\s*|\s+)?[\p{Script=Han}·]{2,4}(?=\s*[（(]\s*${PHONE}\s*[）)]|\s+\S|正在)`, 'gu');
// A courier after a facility's hyphen or "的", before a phone in brackets: "<facility>-<name>（<mobile>）", "【…】的<name>（<mobile>）".
const LINKED_PERSON = new RegExp(String.raw`(?:[-－—]|的)\s*[\p{Script=Han}·]{1,6}\s*(?=[（(]\s*${PHONE}\s*[）)])`, 'gu');
// A pickup point and the address after it: "已到达[代收点](<shop>)<address>" keeps "代收点".
const PICKUP = /\[?(代收点|驿站|快递柜|自提点)\]?[^，,。；;！!【】]*/gu;
// A signatory, "由<name>签收".
const SIGNATORY = /由[^，,。；;【】]{1,20}签收/gu;
// A bracket, which a row closes with the courier's hotline notice or uses for a phone.
const BRACKET = /[（(][^（）()]{0,200}[）)]|【[^【】]{0,200}】|\[[^[\]]{0,60}\]/gu;
// What reaches a person: a phone or the words that give one, a role before a colon, a signer or a recipient.
const REACH = /电话|手机|致电|联系|电联|热线|客服|外呼|呼叫|投诉|微信|公众号|[员人][:：]|签收人|收件人|收货人|代收人|揽收人|揽件人|(?<![A-Z\d])\d{5,}/iu;
// A courier's closing words, which say nothing about the parcel.
const FILLER = /^(?:如有|如遇|感谢|期待|有事)/u;
// A clause ends at a comma outside brackets, a sentence at a stop outside brackets.
const CLAUSE = /(?<=[，,；;])(?![^【】]*】)(?![^（）()]*[）)])/u;
const SENTENCE_END = /[。！!](?![^【】]*】)(?![^（）()]*[）)])/u;

/** A waybill on Stone New Zealand's tracker, without spaces or hyphens. */
export function normalizeStonewzealandNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Stone New Zealand waybills are 8 to 30 letters and digits');
  return number;
}

/** A text without the brackets that give a phone or reach a person. */
function withoutContactBrackets(text: string): string {
  return text.replace(BRACKET, (whole) => (REACH.test(whole) ? '' : whole));
}

/**
 * A row's wording: its first sentence, without the couriers and phones it names, the
 * recipient or signer, and the courier's hotline notices. The rows after customs are the
 * Chinese courier's sentences relayed whole.
 */
export function stonewzealandRow(info: string): GinfoRowText {
  const text = withoutContactBrackets(info.replace(ROLE_PERSON, '$1').replace(LINKED_PERSON, '').replace(SIGNATORY, '签收')).replace(PICKUP, '$1');
  const end = text.search(SENTENCE_END);
  const kept: string[] = [];
  // The first sentence, up to the first clause that reaches a person or only closes the courier's message.
  for (const clause of (end >= 0 ? text.slice(0, end) : text).split(CLAUSE)) {
    const words = clause.trim();
    if (REACH.test(words) || FILLER.test(words)) break;
    kept.push(words);
  }
  return { description: kept.join('').replace(/\s+/gu, ' ').replace(/^[\s,，;；:：]+|[\s,，;；:：]+$/gu, '') };
}

/** A row's place without the phone a courier's facility gives beside it. */
export function stonewzealandPlace(place: string): string {
  return withoutContactBrackets(place).trim();
}

/**
 * The zone of a row's clock: the courier's rows in China are on China's clock, by the
 * facility they name, else by the destination. Stone New Zealand's own rows, which name
 * the country alone, are dated by their day and keep it.
 */
export function stonewzealandZone(place: string): GinfoRowZone | null {
  if (OWN_PLACES.has(place)) return null;
  return { zone: CHINA, basis: place ? 'place' : 'destination' };
}

/**
 * Stone New Zealand's tenant of the GInfo server, which answers in GBK. A record names the
 * Chinese courier that delivers the parcel in TRANSKIND and its waybill in TRANS_NBR.
 */
export const STONEWZEALAND: GinfoTenant = {
  carrier: CARRIER, provider: PROVIDER, api: STONEWZEALAND_API, site: STONEWZEALAND_SITE, normalize: normalizeStonewzealandNumber,
  stage: stonewzealandStage, statusMap, row: stonewzealandRow, place: stonewzealandPlace, zone: stonewzealandZone,
  destinationTown: true, encoding: 'gb18030', transfers: { 韵达: 'yunda', 圆通: 'yto', 申通: 'sto', 中通: 'zto' },
};

/** The record Stone New Zealand's tracker returns for one number, decoded. */
export const parseStonewzealand = (body: string, raw: string, readAt?: number): CarrierResult => parseGinfo(STONEWZEALAND, body, raw, readAt);
