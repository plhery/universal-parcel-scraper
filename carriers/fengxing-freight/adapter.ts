import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Wuxi Fengxing International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fengxing-freight', 'Wuxi Fengxing International Freight', '369592.ollogistic.com', 3607);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
