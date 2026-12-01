import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yosenda Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yosenda', 'Yosenda Supply Chain', 'ysd.ollogistic.com', 1453);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
