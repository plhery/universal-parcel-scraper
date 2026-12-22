/** Recognition for the airlines whose own lookup takes an air waybill. */
import { normalizeTrackingNumber } from '../detection/index.js';
import { isValidAirWaybill } from '../detection/numericChecksums.js';
import { recognizeFromLookup, type AdapterFactory } from './index.js';

/**
 * The adapter with recognition by its own lookup, asked only about whole air waybills whose check digit holds,
 * written with or without the dash after the airline's prefix. The lookup refuses another airline's prefix as invalid
 * input before any request, which reads as unknown, and has no browser step.
 */
export function recognizesAirWaybills(create: AdapterFactory): AdapterFactory {
  return (environment) => {
    const adapter = create(environment);
    return { ...adapter, recognize: (number, context) => recognizeFromLookup(() => adapter.track({ number }, context), () => isValidAirWaybill(normalizeTrackingNumber(number))) };
  };
}
