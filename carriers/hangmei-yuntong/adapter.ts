import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Hangmei Yuntong International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hangmei-yuntong', 'Hangmei Yuntong International Freight', 'hmyt.ollogistic.com', 486);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
