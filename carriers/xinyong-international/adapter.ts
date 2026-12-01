import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xinyong International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xinyong-international', 'Xinyong International Freight', 'xyh.ollogistic.com', 3583);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
