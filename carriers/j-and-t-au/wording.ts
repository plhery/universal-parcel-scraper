/**
 * The sentences of J&T's "official" platform. A scan is one sentence, which can name in brackets the depot, the
 * courier with a phone, and who took the parcel. `jAndTShown` gives the sentence a reader sees, `jAndTWording`
 * the sentence without anyone it names, which stages the scan.
 */
import { clean } from '../../core/transport/text.js';

// The courtesy some sentences close with, which offers the customer service number: "If you have any questions,
// please call, Thank you for your patience.", "If you have any questions,please call. We look forward to serving you again."
const COURTESY = /\s*If you have any questions\s*,\s*please call\b.*$/isu;

/** A scan's sentence without the courtesy it closes with. */
export function withoutCourtesy(sentence: string): string {
  return sentence.replace(COURTESY, '');
}

// The page sets text in 【】 apart; like square brackets, it can hold a person, a phone or a branch.
const BRACKETED = /【[^】]{0,200}】|\[[^\]]{0,200}\]/gu;
// The customer service line some scans end with: "Customer service: 13 00 00", "客服热线：130000".
const HOTLINE = /\s*(?:customer\s+service(?:\s+(?:hotline|number))?|(?:官网)?客服(?:热线|电话)?)\s*[:：]?\s*\+?\d[\d\s-]*\d/giu;
// Who signed for, received or collected the parcel, to the end of the sentence: "signed for by Sample Person".
const RECEIVER = /\b((?:signed(?:\s+for)?|received|collected)\s+)by\b[^.。;；]*/giu;
// The same person, in brackets or to the end of the sentence: "signed for by [Sample Person]".
const RECEIVER_NAME = /\b((?:signed(?:\s+for)?|received|collected)\s+by\s+)(?:\[([^\]]{1,120})\]|【([^】]{1,120})】|([^.。;；[【]{1,120}))/iu;
// The recipient a sentence names in brackets: "The recipient [Sample Person] could not be reached".
const RECIPIENT = /(?:\b(?:recipient|receiver|consignee)|收件人)\s*[:：]?\s*(?:\[([^\]]{1,120})\]|【([^】]{1,120})】)/iu;
const ROLES = 'courier|driver|rider|recipient|receiver|consignee|signer|signatory|sender|contact';
// A role followed by its person, after a colon or in brackets: "Courier: Sample Person", "driver (Sample Person)".
const PERSON = String.raw`(?:\s*[:：][^.。;；,，]*|(?:\s*(?:\([^)]{0,200}\)|（[^）]{0,200}）))+)`;
const NAMED = new RegExp(String.raw`\b(${ROLES})${PERSON}`, 'giu');
const NAMED_ZH = new RegExp(String.raw`(签收人|收件人|寄件人|派件员|快递员|业务员|派送员|收派员|司机|联系人)${PERSON}`, 'gu');
// A role left alone as the last sentence once its person is gone.
const BARE_ROLE = new RegExp(String.raw`(?<=[.。])\s*(?:${ROLES})\s*[.。]?$`, 'iu');
// The sender with the name or phone after it, which is not the reader's.
const SENDER = /\s*(?:\bsender|寄件人)(?:\s*(?:\[[^\]]{0,200}\]|【[^】]{0,200}】|\([^)]{0,200}\)|（[^）]{0,200}）))+|\s*(?:\bsender|寄件人)\s*[:：][^.。;；,，]*/giu;
// A run of eight or more digits, with spaces, brackets, dots or hyphens between them, as phone numbers are written; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){7,}(?![A-Z\d])/giu;

/** A sentence's words without what taking a part out leaves: empty brackets, a space before a stop, loose punctuation. */
const tidy = (text: string, max?: number): string => clean(text.replace(/\(\s*\)|（\s*）/gu, '').replace(/\s+([,.;:!?，。；：])/gu, '$1'), max)
  .replace(/([,;:，；：])(?=[.。])/gu, '').replace(/^[\s,;:，；：\-–]+|[\s,;:，；：\-–]+$/gu, '');

/**
 * A scan's sentence as a reader sees it, with the depot, the courier and their phone, and who took the parcel, whose
 * name loses its brackets. The customer service line, the courtesy that offers it and the sender are left out.
 */
export function jAndTShown(sentence: string): string {
  return tidy(withoutCourtesy(sentence).replace(RECEIVER_NAME, (_, by: string, square?: string, corner?: string, bare?: string) => `${by}${square ?? corner ?? bare}`)
    .replace(HOTLINE, '').replace(SENDER, ''), 500);
}

/**
 * A scan's sentence without the people and phones it can name: anything in
 * brackets, the customer service line and the courtesy that offers it, who
 * signed for the parcel, a person after their role, and phone numbers. It
 * stages the scan.
 */
export function jAndTWording(sentence: string): string {
  const text = withoutCourtesy(sentence).replace(BRACKETED, ' ').replace(HOTLINE, '').replace(RECEIVER, '$1')
    .replace(NAMED, '$1').replace(NAMED_ZH, '$1').replace(PHONE, '');
  return tidy(tidy(text).replace(BARE_ROLE, ''));
}

// The courier a sentence names in brackets, with the phone to reach them in the next: "Courier [Sample Person] [0400 000 000]".
const COURIER = /(?:\b(?:courier|driver|rider)|派件员|快递员|派送员)\s*[:：]?\s*(\[[^\]]{1,120}\]|【[^】]{1,120}】)(\s*(?:\[[^\]]{1,60}\]|【[^】]{1,60}】|[+\d][\d\s().-]*))?/iu;

const withoutPhone = (name: string): string => clean(name.replace(PHONE, ''), 120);

/** Who a sentence says signed for, received or collected the parcel, without a phone. */
export function jAndTReceiver(sentence: string): string {
  const match = RECEIVER_NAME.exec(withoutCourtesy(sentence));
  return match ? withoutPhone(match[2] ?? match[3] ?? match[4] ?? '') : '';
}

/** The recipient a sentence names in brackets, without a phone. */
export function jAndTRecipient(sentence: string): string {
  const match = RECIPIENT.exec(sentence);
  return match ? withoutPhone(match[1] ?? match[2] ?? '') : '';
}

/** The courier a sentence names in brackets, and the phone it gives to reach them. */
export function jAndTCourier(sentence: string): { name: string; phone: string } {
  const [run = '', named = ''] = COURIER.exec(sentence) ?? [];
  return { name: withoutPhone(named.slice(1, -1)), phone: run.match(PHONE)?.[0].trim() ?? '' };
}
