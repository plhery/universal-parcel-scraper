import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shaoxing Yichen International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yichen-freight', 'Shaoxing Yichen International Freight', 'yichen.ollogistic.com', 3349);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
