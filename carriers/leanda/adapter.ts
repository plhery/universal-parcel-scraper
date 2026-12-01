import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Leanda International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('leanda', 'Leanda International Freight', 'ladline.ollogistic.com', 198);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
