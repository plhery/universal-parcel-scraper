import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Haohai Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('haohai-freight', 'Haohai Freight', 'szhhhy.ollogistic.com', 43);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
