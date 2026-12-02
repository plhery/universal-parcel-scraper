import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jitu International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jitu-freight', 'Jitu International Freight', 'jtexpress.ollogistic.com', 2271);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
