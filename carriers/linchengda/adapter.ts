import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Linchengda International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('linchengda', 'Linchengda International Freight', 'szlcda56.ollogistic.com', 121);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
