import type { CarrierResult } from './index.js';

const SPOT = /^(?:left|placed|dropped|dejado)\b|\b(?:door|dock|porch|garage|desk|reception|lobby|locker|gate|(?:mail|parcel) ?(?:box|room)|puerta|porter[ií]a|portaria|recepci[oó]n|recep[cç][aã]o|vigil[aâ]ncia)\b/iu;
// The recipient, in the words couriers write where a name goes.
const RECIPIENT = new RegExp(`^(?:(?:the|el|la|il|lo|o|a|le|l|der|die|de) ?['’]?)?(?:${[
  'customer', 'client', 'clientes?', 'mism[oa]', 'mesm[oa]', 'pr[oó]pri[oa]', 'titular', 'interesad[oa]', 'recebedor', 'destinat[aá]ri[oa]', 'intestatari[oa]',
  'destinataire', 'destinatar(?:ul)?', 'empf[aä]nger(?:[∗*:_/]?in)?', 'ontvanger', 'klant', 'geadresseerde', 'odbiorca', 'adresat', 'klient', 'p[rř][ií]jemce', 'c[ií]mzett',
  'получатель', 'адресат', 'клиент', 'al[iı]c[iı]', '客户(?:本人)?', '본인',
].join('|')})$`, 'iu');
// The same in the words the apps know and word in the reader's language: they stay as written.
const KNOWN_RECIPIENT = /^(?:self|(?:the )?(?:recipient|receiver|consignee|addressee)|(?:本人|收件人)(?:签收)?)$/iu;
const NOBODY = /^(?:n\/?a|none|null|unknown|pod|no (?:one|sign\w*)|(?:sign|stamp)(?:ed|ature)?(?:\s*(?:&|and)\s*(?:sign\w*|stamp\w*))?|seal|por asignar)$/iu;
// Those of them, and others, that no person is called.
const NO_NAME = /^(?:ok(?:ay)?|signed|signature|delivered|no sign\w*|por asignar|已?签收)$/iu;
// An identity number some couriers write after the name: "NAME CC 12345678", "NAME - 12.345.678".
const IDENTITY = /[\s,;:/(-]*(?:\b(?:c\.? ?[ci]\.?|dni|nit|rut|rg|cpf|c[eé]dula|id)[\s.:#nº°-]*)?\d[\d.-]{5,}\)?$/iu;

/** Whether a field for a person holds a word for the recipient instead of a name. */
export const namesRecipient = (written: string): boolean => KNOWN_RECIPIENT.test(written.trim()) || RECIPIENT.test(written.trim());

/** Who signed as a result tells it: "Recipient" for the recipient's words in any language, nothing for a word that names nobody. */
export function plainSigner(written: string): string | undefined {
  const taker = written.trim().replace(/[.!]+$/, '');
  if (NO_NAME.test(taker)) return undefined;
  return RECIPIENT.test(taker) ? 'Recipient' : written;
}

/** Who signed, or where the driver left the parcel: a driver writes either, or a word for no one, into the signer's field. */
export function signerOrSpot(written: string): Pick<CarrierResult, 'signed_by' | 'delivery_note'> {
  const taker = written.replace(IDENTITY, '').trim();
  if (namesRecipient(taker)) return { signed_by: 'Recipient' };
  if (!/\p{L}{2}/u.test(taker) || NOBODY.test(taker)) return {};
  return SPOT.test(taker) ? { delivery_note: taker } : { signed_by: taker };
}
