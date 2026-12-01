import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Teng Hong's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('teng-hong', 'Teng Hong', 'thboss1668.ollogistic.com', 3544);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
