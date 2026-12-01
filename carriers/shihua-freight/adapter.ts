import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shihua International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('shihua-freight', 'Shihua International Freight', 'gch56.ollogistic.com', 53);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
