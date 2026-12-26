import type { AdapterFactory } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { isLianyuNotice, lianyuStage } from './status.js';

/** Lianyu International's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://www.lygjexpress.cn:8082';

/**
 * The tenant names no number shape or partner of its own. Its map stages the platform's own rows and leaves the rest
 * to the shared rules. Rows a partner abroad writes can come on its clock, which the record does not name, so every
 * row keeps its wall clock.
 */
export const TENANT: HualeiTenant = { carrier: 'lianyu-international', provider: 'Lianyu International', origin: ORIGIN, stage: lianyuStage,
  notice: isLianyuNotice, wallClocks: true };

// DHL's row for the parcel at the retail outlet it names: "The shipment is available for pickup at retail outlet …."
const RETAIL_OUTLET = /^the shipment is available for pickup at retail outlet (\S.{0,160}?)\.?$/i;

/** The retail outlet DHL's row names, while the parcel waits there and once it was collected there. */
export function withRetailOutlet(result: CarrierResult): CarrierResult {
  const steps = (result.events ?? []).filter((event) => event.stage && event.stage !== 'registered' && event.stage_source !== 'none');
  const last = steps[steps[0]?.stage === 'delivered' ? 1 : 0];
  const outlet = last?.stage === 'ready_for_pickup' ? RETAIL_OUTLET.exec(last.description ?? '')?.[1] : undefined;
  return outlet ? { ...result, pickup_point: outlet } : result;
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'lianyu-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: async (input, context) => withRetailOutlet(await tracker.fetch(input.number, context)),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
