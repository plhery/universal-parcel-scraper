import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shenzhen Donghao International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('donghao-shenzhen', 'Shenzhen Donghao International Freight', 'donghaoexp.ollogistic.com', 97);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
