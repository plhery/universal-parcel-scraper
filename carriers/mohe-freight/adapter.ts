import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Mohe International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('mohe-freight', 'Mohe International Freight', 'moo.ollogistic.com', 3247);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
