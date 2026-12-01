import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yimai Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yimai-supply-chain', 'Yimai Supply Chain', 'ymgyl.ollogistic.com', 2582);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
