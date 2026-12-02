import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xieshida International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xieshida', 'Xieshida International Logistics', 'xsdfba.ollogistic.com', 3878);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
