import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Wanshang International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('wanshang-supply-chain', 'Wanshang International Supply Chain', 'wanshang.ollogistic.com', 734);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
