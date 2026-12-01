import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jinhong Shipping Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinhong-shipping', 'Jinhong Shipping Supply Chain', 'jhhy.ollogistic.com', 76);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
