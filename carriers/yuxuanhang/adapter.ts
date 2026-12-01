import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yuxuanhang International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yuxuanhang', 'Yuxuanhang International Freight', 'szyxh168.ollogistic.com', 701);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
