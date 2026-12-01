import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Beijing Hongsheng International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hongsheng-supply-chain', 'Beijing Hongsheng International Supply Chain', '289005.ollogistic.com', 3646);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
