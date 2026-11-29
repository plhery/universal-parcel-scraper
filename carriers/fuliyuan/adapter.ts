import type { AdapterFactory } from '../../core/adapter/index.js';
import { KepponTracker, type KepponTenant } from '../huaxintai/keppon.js';
import { fuliyuanStage, statusMap } from './status.js';

/** Fuliyuan Logistics (富利源物流) on Keppon's shared tracking page, under the tenant id its site links with. */
export const FULIYUAN: KepponTenant = {
  carrier: 'fuliyuan', provider: 'Fuliyuan Logistics', page: 'http://se.keppon.cn:8057/OnlineTrack.aspx', cid: '6212',
  stage: fuliyuanStage, statusMap,
};

/** No recognition: one sample shows the firm's FLY waybills, too few for a detection rule to offer them. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new KepponTracker(FULIYUAN, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: FULIYUAN.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
