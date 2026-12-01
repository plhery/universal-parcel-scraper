import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Wanyunda International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('wanyunda', 'Wanyunda International Freight', 'wydexp.ollogistic.com', 1620);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
