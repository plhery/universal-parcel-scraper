import type { CarrierResult } from './index.js';

const SPOT = /^(?:left|placed|dropped)\b|\b(?:door|dock|porch|garage|desk|reception|lobby|locker|gate|(?:mail|parcel) ?(?:box|room))\b/iu;
const NOBODY = /^(?:n\/?a|none|null|unknown|pod|signed|signature|no (?:one|sign\w*)|customer|recipient|consignee|receiver)$/iu;

/** Who signed, or where the driver left the parcel: a driver writes either, or a word for no one, into the signer's field. */
export function signerOrSpot(written: string): Pick<CarrierResult, 'signed_by' | 'delivery_note'> {
  if (!/\p{L}{2}/u.test(written) || NOBODY.test(written)) return {};
  return SPOT.test(written) ? { delivery_note: written } : { signed_by: written };
}
