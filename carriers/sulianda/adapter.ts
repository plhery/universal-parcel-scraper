import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Quanzhou Sulianda International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('sulianda', 'Quanzhou Sulianda International Freight', 'qzsld.ollogistic.com', 3454);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
