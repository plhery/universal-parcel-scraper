import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Lingqihang Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('lingqihang', 'Lingqihang Freight', 'lqh.ollogistic.com', 1048);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
