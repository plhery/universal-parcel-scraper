import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Gude International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('gude-supply-chain', 'Gude International Supply Chain', 'gde56.ollogistic.com', 227);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
