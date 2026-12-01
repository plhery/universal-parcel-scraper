import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yuean International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yuean-international', 'Yuean International Supply Chain', 'yean56.ollogistic.com', 2411);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
