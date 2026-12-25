import { namesEmail, withoutEmail } from './email.js';
import type { CarrierResult } from './index.js';
import { namesRecipient, plainSigner } from './signer.js';

const LETTER = /\p{L}/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// What a form holds where nobody filled a name in.
const STAND_IN = /^[^\p{L}\p{N}]*(?:null|undefined|none|unknown|n\s*[/.]\s*a|not (?:available|provided|specified|known))[^\p{L}\p{N}]*$/iu;
// Evri's and Packeta's mark for the kind of parcel, Evri's for a consolidator's account, and the field's own heading at Colis Privé.
const NO_SENDER = /^(?:[bc]2[bc]|sender|shipper|gb|logistics-\d+)$/i;
// A phone, or an identity document's number as the post in Kazakhstan and Shopee's couriers in Brazil type it, with the
// words and signs that introduce it. Spain's documents carry a letter at an end ("00000000T", "X0000000T").
const LONG_NUMBER = /[\s,;:/|(#-]{0,4}(?<![\p{L}\p{N}])(?:(?:cpf|cnpj|rg|id|dni|nie|nit|iin|иин|tel|telefone|fone|phone|mobile|тел)(?!\p{L})[\s.:#-]{0,4})?(?:\+|[xyz]-?)?\d(?:[\s.()/-]{0,2}\d){6,}(?:-?[a-z](?![\p{L}\p{N}]))?\)?/giu;
// A phone in an address: with its country's code or a label, or a run of digits longer than any postcode.
const PHONE = /[ \t,;(]{0,4}(?:(?:(?<!\p{L})(?:tel|telephone|phone|mobile|тел)(?!\p{L})|电话|手机)[ \t.:：#-]{0,4}\+?\d(?:[ \t.()/-]{0,2}\d){6,}|\+\d(?:[ \t.()-]{0,2}\d){8,}|(?<![\p{L}\p{N}-])\d{11,15}(?![\p{L}\p{N}-]))\)?/giu;

// Where a courier in China left the parcel, written where the signer's name goes: "签收人：家门口".
const DOORSTEP = /(?:门口|门前|门外)$/u;

// A part of an address, between commas or on a line of its own, that says nothing.
const EMPTY_PART = /(?<=^|[,\n])[ \t]*(?:null|undefined|n\/a|-+)[ \t]*(?:,|(?=\n|$))/giu;

const PEOPLE = ['receiver_name', 'signed_by', 'courier_name'] as const;
const NAMING = ['sender_name', 'receiver_name', 'receiver_address', 'signed_by', 'courier_name', 'courier_phone', 'delivery_note', 'pickup_point'] as const;

/** A person's name without the phone or document number typed beside it. A firm's own can open with one ("9999-0000 Québec inc."). */
function personName(name: string): string {
  const cut = name.replace(LONG_NUMBER, (found, at: number) => (LETTER.test(name.slice(0, at)) || !LETTER.test(name.slice(at + found.length))
    || found.replace(/\D/g, '').length > 8 || /\p{L}/u.test(found) ? ' ' : found));
  return cut === name ? name : cut.replace(/\s+/g, ' ').trim();
}

/** An address without the recipient's phone or a part nobody filled in ("null, Exampletown"). */
function plainAddress(address: string): string {
  const cut = address.replace(PHONE, '').replace(EMPTY_PART, '');
  return cut === address ? address : cut.replace(/[ \t,;]+$/gm, '').replace(/\n{2,}/g, '\n').trim();
}

/**
 * Leaves out of a result's names, addresses and notes what says nothing or isn't theirs: one masked whole or filled in
 * with signs, a form's stand-in, an e-mail address, and the phone or the document's number beside a person's name or in
 * their address. A word for the recipient is no name, and as the signer it reads "Recipient"; a doorstep in the signer's
 * place is the delivery's note.
 */
export function tidyNames(result: CarrierResult): void {
  if (result.signed_by && DOORSTEP.test(result.signed_by.trim())) {
    result.delivery_note ||= result.signed_by.trim();
    delete result.signed_by;
  }
  for (const field of NAMING) {
    const told = result[field];
    if (!told) continue;
    const person = (PEOPLE as readonly string[]).includes(field);
    let value = namesEmail(told) ? told.split('\n').map(withoutEmail).filter(Boolean).join('\n') : told;
    if (person) value = personName(value);
    if (field === 'receiver_address') value = plainAddress(value);
    if (field === 'signed_by') value = plainSigner(value) ?? '';
    if (field === 'receiver_name' && namesRecipient(value)) value = '';
    if ((person ? LETTER : LETTER_OR_DIGIT).test(value) && !STAND_IN.test(value)
      && !(field === 'sender_name' && NO_SENDER.test(value.trim()))) result[field] = value;
    else delete result[field];
  }
  const country = result.destination_country_name;
  if (country && (!LETTER.test(country) || STAND_IN.test(country))) delete result.destination_country_name;
}
