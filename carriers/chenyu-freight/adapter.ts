import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Chenyu International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('chenyu-freight', 'Chenyu International Freight', 'chenyuexp.ollogistic.com', 493);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
