import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shanghai Huipaida International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huipaida', 'Shanghai Huipaida International Freight', 'hpd340822.ollogistic.com', 3233);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
