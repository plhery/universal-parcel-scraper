import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yufeng Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yufeng-supply-chain', 'Yufeng Supply Chain', '612918.ollogistic.com', 3477);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
