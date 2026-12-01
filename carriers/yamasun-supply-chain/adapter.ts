import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yamasun International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yamasun-supply-chain', 'Yamasun International Supply Chain', 'amasonscm.ollogistic.com', 661);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
