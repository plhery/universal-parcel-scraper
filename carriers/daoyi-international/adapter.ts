import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Daoyi International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('daoyi-international', 'Daoyi International Logistics', 'dycargo.ollogistic.com', 619);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
