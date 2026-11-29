import type { AdapterFactory } from '../../core/adapter/index.js';
import { KepponTracker, type KepponTenant } from '../huaxintai/keppon.js';
import { gyjjwlStage, statusMap } from './status.js';

/**
 * Guiyang Jiaji Transport (贵阳佳吉) on Keppon's shared tracking page, under the tenant id its site's 货单查询 link
 * gives. The site links Keppon's WeChat page; the platform's tracking page answers the same tenant id.
 */
export const GYJJWL: KepponTenant = {
  carrier: 'gyjjwl', provider: 'Guiyang Jiaji Transport', page: 'http://se.keppon.cn:8057/OnlineTrack.aspx', cid: '7103',
  stage: gyjjwlStage, statusMap,
};

/** No recognition: the firm's waybills are bare digits, a shape many carriers share. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new KepponTracker(GYJJWL, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: GYJJWL.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
