import { carrierErrorKind, IndeterminateError } from '../errors/index.js';
import { isFinalStage } from './final.js';
import type { CarrierResult } from './index.js';

/** Each parcel is one more request, so a shipment of more than this many is not read parcel by parcel. */
export const MAX_SHIPMENT_PARCELS = 6;

/**
 * The parcel that stands for a shipment of several, which is over only when every parcel of it is: the first one still
 * on its way, else one sent back, else the last to be delivered. The parcels are read one after another, and no further
 * than the first still on its way. A parcel its carrier has not seen yet leaves the answer open: the shipment is known.
 */
export async function lastParcelOut(
  provider: string, codes: readonly string[], read: (code: string) => Promise<CarrierResult>,
): Promise<CarrierResult> {
  let last: CarrierResult | undefined;
  for (const code of codes) {
    const result = await read(code).catch((error: unknown) => {
      if (carrierErrorKind(error) !== 'not_found') throw error;
      throw new IndeterminateError(provider, `${provider} has no scans yet for one of the shipment's parcels`, { cause: error });
    });
    if (!isFinalStage(result.current_stage)) return result;
    if (!last || later(result, last)) last = result;
  }
  if (!last) throw new TypeError('A shipment has at least one parcel');
  return last;
}

function later(result: CarrierResult, than: CarrierResult): boolean {
  const back = (parcel: CarrierResult) => parcel.current_stage === 'returned';
  if (back(result) !== back(than)) return back(result);
  const at = (parcel: CarrierResult) => {
    const clock = parcel.last_update ?? parcel.last_update_local;
    return typeof clock === 'string' ? Date.parse(clock) : 0;
  };
  return at(result) > at(than);
}
