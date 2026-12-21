// A mainland Chinese mobile number, with or without the country code: the courier's, a station keeper's or a
// branch manager's own phone, which Chinese couriers' scans give beside a name. Not part of a longer run of
// digits or letters, as a waybill is. Several joined by "或", "/" or "、" go together.
const MOBILE = String.raw`(?<![A-Za-z0-9+-])(?:\+?86[\s-]?)?1[3-9]\d{9}(?![A-Za-z0-9])`;
const MOBILES = String.raw`${MOBILE}(?:\s*(?:或|/|、)\s*${MOBILE})*`;
// The words that introduce one: "电话：", "联系电话:", "手机号码：", "contact number: ".
const LABEL = String.raw`(?:(?:联系|派件员?|派送员?|快递员|收派员|司机|营业部|网点|站点|驿站)?(?:电话|手机|联系方式)(?:号码?)?|\b(?:contact|tel(?:ephone)?|phone|mobile)(?:\s+(?:number|no\.?|phone))?)\s*[:：]?\s*`;
const SEPARATOR = String.raw`[，,；;、|]?\s*`;
// One in brackets goes with them, "（电话：…）" or "(…)"; else the separator and label ahead of it do.
const ENCLOSED = new RegExp(String.raw`\s*(?:[（(]\s*(?:${LABEL})?${MOBILES}\s*[)）]|【\s*(?:${LABEL})?${MOBILES}\s*】)`, 'giu');
const LABELLED = new RegExp(String.raw`${SEPARATOR}${LABEL}${MOBILES}`, 'giu');
// A bare one only in Chinese words, and not after the words that give a waybill or order number.
const BARE = new RegExp(String.raw`(?<!(?:单号|编号|订单|运单)(?:码)?\s*[:：]?\s*)${SEPARATOR}${MOBILES}`, 'gu');
const HAN = /\p{Script=Han}/u;

/**
 * Words without the mainland Chinese mobile numbers they give, with the label or brackets that
 * introduce one: a courier's or station keeper's own phone. Results keep it, for the parcel's owner to call;
 * a host leaves it out where it shows the history to other people. Words naming none are returned unchanged.
 */
export function withoutChineseMobiles(text: string): string {
  if (!/1[3-9]\d{9}/.test(text)) return text;
  let cut = text.replace(ENCLOSED, '').replace(LABELLED, '');
  if (HAN.test(cut)) cut = cut.replace(BARE, '');
  if (cut === text) return text;
  return cut
    .replace(/([（(])\s*[.。,，;；:：]\s*/gu, '$1')
    .replace(/\s*[,，;；、|]+\s*([)）】])/gu, '$1')
    .replace(/[（(]\s*[)）]|【\s*】/gu, '')
    .replace(/([，,；;])\s*[，,；;]+/gu, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[\s,;:，；：、|]+|[\s,;:，；：、|]+$/gu, '')
    .trim();
}
