import type { AdapterFactory } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HualeiTracker } from '../gzyl/hualei.js';
import { JYTWL } from './parser.js';

// Posti's copied rows of a parcel at the pick-up point their place names: "Toimitettu noutopisteeseen" and
// "L?hetys noudettavissa", in the letters GBK leaves.
const AT_POINT = /noutopisteeseen|noudettavissa/i;

/** The pick-up point Posti's rows name, while the parcel waits there and once it was collected there. */
export function withPostiPoint(result: CarrierResult): CarrierResult {
  const steps = (result.events ?? []).filter((event) => event.stage);
  const last = steps[steps[0]?.stage === 'delivered' ? 1 : 0];
  return last?.stage === 'ready_for_pickup' && last.location && AT_POINT.test(last.description ?? '') ? { ...result, pickup_point: last.location } : result;
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(JYTWL, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'jytwl', recordsSteps: true, steps: ['direct', 'retry'],
    track: async (input, context) => withPostiPoint(await tracker.fetch(input.number, context)),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
