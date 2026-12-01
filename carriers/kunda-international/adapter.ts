import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Kunda International's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('kunda-international', 'Kunda International', 'szkdgj.ollogistic.com', 217);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
