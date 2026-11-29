import type { AdapterFactory } from '../../core/adapter/index.js';
import { KepponTracker, type KepponTenant } from '../huaxintai/keppon.js';
import { jiajisongStage, statusMap } from './status.js';

/**
 * Jiajisong Transport (加急送) on Keppon's shared tracking page, under the tenant id its site links with.
 * The site links the page by an address the platform has left; the platform's host answers on the same port.
 */
export const JIAJISONG: KepponTenant = {
  carrier: 'jiajisong', provider: 'Jiajisong Transport', page: 'http://se.keppon.cn:8056/OnlineTrack.aspx', cid: '6022',
  stage: jiajisongStage, statusMap,
};

/** No recognition: one sample shows the firm's JJS waybills, too few for a detection rule to offer them. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new KepponTracker(JIAJISONG, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: JIAJISONG.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
