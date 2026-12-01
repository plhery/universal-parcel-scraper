import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jialin Yuntong International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jialin-yuntong', 'Jialin Yuntong International Freight', 'jlexpo.ollogistic.com', 744);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
