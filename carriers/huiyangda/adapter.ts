import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { TrackingByNosTracker, type TrackingByNosTenant } from '../cttyex/adapter.js';
import { normalizeTrackingByNosNumber } from '../cttyex/parser.js';
import { HUIYANGDA_NOT_FOUND, huiyangdaMappedStage, huiyangdaScan, huiyangdaStage } from './status.js';

/** The lookup Huiyangda International Logistics's tracking page makes. */
export const API = 'https://api.szhydo.cn/index/tracknumber/getTrackingByNos';

const normalize = (raw: string): string => normalizeTrackingByNosNumber(raw, 'Huiyangda International Logistics');

/**
 * Huiyangda International Logistics's tracker, CTTYEX's system on its own host. Its replies with scans do not say which clock their
 * rows use: they keep their wall clocks, a town they open with in lower case is their place, and
 * its array is read whether it comes as it is or encoded once more, as the system's trackers send it.
 */
export const TENANT: TrackingByNosTenant = { carrier: 'huiyangda', provider: 'Huiyangda International Logistics', api: API, normalize,
  stage: huiyangdaStage, summaryStage: huiyangdaMappedStage, notFound: HUIYANGDA_NOT_FOUND, scan: huiyangdaScan, wallClocks: true, encodedTwice: true };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TrackingByNosTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'huiyangda', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
