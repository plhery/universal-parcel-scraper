import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Santong Yida's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('santong-yida', 'Santong Yida', 'styd.ollogistic.com', 1058);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
