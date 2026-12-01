import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Anyida International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('anyida', 'Anyida International Freight', 'ayd131419.ollogistic.com', 3286);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
