import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** HHM Express's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hhm-express', 'HHM Express', 'hhm.ollogistic.com', 1313);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
