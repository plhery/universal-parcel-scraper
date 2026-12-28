import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { isValidJAndTGermanyDigits } from '../../core/detection/prefixedChecksums.js';
import type { CarrierResult } from '../../core/result/index.js';
import { clean } from '../../core/transport/text.js';
import { normalizeJAndTNumber, parseJAndT, type JAndTNetwork } from '../j-and-t-au/official.js';
import { jAndTDeStage, jAndTDeStartsReturn } from './status.js';

export const PROVIDER = 'J&T Express Germany';

// How the parcel was delivered, which the delivered scan gives in brackets: one of the ways the site
// offers, such as "Left with neighbor", or its own words, such as "Signed by recipient".
const DELIVERY_TYPE = /\s*The delivery type is\s*【([^】]{0,200})】\s*\.?/iu;
// Any other text the scan sets apart in brackets, such as the neighbour's name.
const BRACKETS = /【([^】]{0,200})】|\[([^\]]{0,200})\]/gu;
// The closing line of the delivered scan: "If you have any questions or complaints, please call our customer service hotline at +49 …".
const HOTLINE = /\s*If you have any questions or complaints, please call our customer service hotline(?: at)?[^.]*?(?:\.(?!\d)|$)/iu;

/**
 * A scan's sentence with what it sets apart in brackets, such as the delivery
 * type, out of them, and without the customer service line it ends with.
 */
export function jAndTDeWording(sentence: string): string {
  return sentence.replace(HOTLINE, '')
    .replace(DELIVERY_TYPE, (_whole, type: string) => (type.trim() ? ` The delivery type is ${type.trim()}.` : ''))
    .replace(BRACKETS, (_whole, corner?: string, square?: string) => ` ${(corner ?? square ?? '').trim()} `);
}

/** Where the delivery type says the parcel was left, such as "Mailbox"; "Signed by recipient" says who took it. */
function deliveryNote(sentence: string): string {
  const type = clean(DELIVERY_TYPE.exec(sentence)?.[1], 120);
  return /^signed\b/iu.test(type) ? '' : type;
}

export const J_AND_T_DE: JAndTNetwork = {
  id: 'j-and-t-de',
  provider: PROVIDER,
  api: 'https://official.jtexpress.eu/official/logisticsTracking/getDetailByWaybillNo',
  country: { country: 'DE' },
  // The waybill J&T Express Germany prints: JTDE and twelve digits.
  number: /^JTDE\d{12}$/,
  layout: 'J&T Express Germany waybills are JTDE and twelve digits',
  wording: jAndTDeWording,
  note: deliveryNote,
  stage: jAndTDeStage,
  startsReturn: jAndTDeStartsReturn,
};

/**
 * A waybill for J&T Express Germany's tracker, in upper case as it prints them; anything else is not one it issues.
 * Its twelve digits typed alone, or behind the last letters of `JTDE`, get all four back when their check digit holds
 * or their series has none.
 */
export function normalizeJAndTDeNumber(raw: string): string {
  const digits = raw.length <= 64 ? /^(?:D?E)?(\d{12})$/.exec(normalizeTrackingNumber(raw))?.[1] : undefined;
  const whole = digits && (isValidJAndTGermanyDigits(digits) || !/^\d{2}00/.test(digits)) ? `JTDE${digits}` : raw;
  return normalizeJAndTNumber(J_AND_T_DE, whole);
}

/** The reply of `getDetailByWaybillNo` for one waybill, as `parseJAndT` reads it. */
export function parseJAndTDe(payload: unknown, raw: string): CarrierResult {
  return parseJAndT(J_AND_T_DE, payload, raw);
}
