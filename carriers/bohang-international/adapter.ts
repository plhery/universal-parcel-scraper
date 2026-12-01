import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Bohang International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('bohang-international', 'Bohang International Logistics', '120662.ollogistic.com', 3601);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
