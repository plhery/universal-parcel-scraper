import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Longxinda Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('longxinda', 'Longxinda Freight', 'lxd56.ollogistic.com', 150);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
