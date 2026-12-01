import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Lingfan International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('lingfan-international', 'Lingfan International Logistics', 'lfhy2018.ollogistic.com', 2349);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
