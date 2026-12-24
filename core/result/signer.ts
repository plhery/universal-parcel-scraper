import type { CarrierResult } from './index.js';

const SPOT = /^(?:left|placed|dropped|dejado)\b|\b(?:door|dock|porch|garage|desk|reception|lobby|locker|gate|(?:mail|parcel) ?(?:box|room)|puerta|porter[ií]a|portaria|recepci[oó]n|recep[cç][aã]o|vigil[aâ]ncia)\b/iu;
const NOBODY = /^(?:n\/?a|none|null|unknown|pod|no (?:one|sign\w*)|(?:sign|stamp)(?:ed|ature)?(?:\s*(?:&|and)\s*(?:sign\w*|stamp\w*))?|seal|(?:the )?(?:customer|recipient|consignee|receiver)|(?:el |la |o |a )?(?:mism[oa]|mesm[oa]|cliente|destinat[aá]ri[oa]|titular)|por asignar)$/iu;
// An identity number some couriers write after the name: "NAME CC 12345678", "NAME - 12.345.678".
const IDENTITY = /[\s,;:/(-]*(?:\b(?:c\.? ?[ci]\.?|dni|nit|rut|rg|cpf|c[eé]dula|id)[\s.:#nº°-]*)?\d[\d.-]{5,}\)?$/iu;

/** Who signed, or where the driver left the parcel: a driver writes either, or a word for no one, into the signer's field. */
export function signerOrSpot(written: string): Pick<CarrierResult, 'signed_by' | 'delivery_note'> {
  const taker = written.replace(IDENTITY, '').trim();
  if (!/\p{L}{2}/u.test(taker) || NOBODY.test(taker)) return {};
  return SPOT.test(taker) ? { delivery_note: taker } : { signed_by: taker };
}
