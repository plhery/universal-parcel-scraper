import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Hengyi International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hengyi-international', 'Hengyi International Logistics', 'hygj188.ollogistic.com', 2462);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
