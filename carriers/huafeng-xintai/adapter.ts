import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huafeng Xintai Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huafeng-xintai', 'Huafeng Xintai Freight', 'hfxtgj.ollogistic.com', 67);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
