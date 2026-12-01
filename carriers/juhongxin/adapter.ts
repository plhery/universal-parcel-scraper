import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Juhongxin International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('juhongxin', 'Juhongxin International Freight', 'jhx.ollogistic.com', 425);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
