import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Litian International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('litian-freight', 'Litian International Freight', 'linktopcn.ollogistic.com', 2644);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
