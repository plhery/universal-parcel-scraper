import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shanghai Chaoda International's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('chaoda-shanghai', 'Shanghai Chaoda International', 'shcdgj.ollogistic.com', 2262);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
