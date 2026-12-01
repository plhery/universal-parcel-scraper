import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Sijitong International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('sijitong-international', 'Sijitong International Logistics', '235012.ollogistic.com', 4057);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
