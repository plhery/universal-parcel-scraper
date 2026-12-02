import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Minghang International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('minghang-international', 'Minghang International Supply Chain', 'mhgj56.ollogistic.com', 2357);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
