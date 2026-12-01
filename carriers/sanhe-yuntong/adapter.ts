import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Sanhe Yuntong Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('sanhe-yuntong', 'Sanhe Yuntong Supply Chain', '318253.ollogistic.com', 3478);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
