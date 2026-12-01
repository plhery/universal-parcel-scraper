import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhejiang Donghao International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('donghao-zhejiang', 'Zhejiang Donghao International Freight', 'zjdh.ollogistic.com', 950);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
