import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Kuayunbang Logistics Technology's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('kuayunbang', 'Kuayunbang Logistics Technology', '17cha56.ollogistic.com', 462);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
