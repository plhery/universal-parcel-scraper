import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { TrackingByNosTracker, type TrackingByNosTenant } from '../cttyex/adapter.js';
import { normalizeTrackingByNosNumber } from '../cttyex/parser.js';
import { CTTYEX_NOT_FOUND, cttyexMappedStage, cttyexStage } from '../cttyex/status.js';

/** The lookup Huiyangda International Logistics's tracking page makes. */
export const API = 'https://api.szhydo.cn/index/tracknumber/getTrackingByNos';

const normalize = (raw: string): string => normalizeTrackingByNosNumber(raw, 'Huiyangda International Logistics');

/**
 * Huiyangda International Logistics's tracker, CTTYEX's system on its own host. No Huiyangda International Logistics reply with scans has been seen: its
 * rows keep their wall clocks and are staged by the system's wording, and its array is read whether it
 * comes as it is or encoded once more, as the system's trackers send it.
 */
export const TENANT: TrackingByNosTenant = { carrier: 'huiyangda', provider: 'Huiyangda International Logistics', api: API, normalize,
  stage: cttyexStage, summaryStage: cttyexMappedStage, notFound: CTTYEX_NOT_FOUND, wallClocks: true, encodedTwice: true };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TrackingByNosTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'huiyangda', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalize(number))),
  };
};
