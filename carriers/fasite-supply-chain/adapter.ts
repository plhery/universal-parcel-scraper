import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Fasite Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fasite-supply-chain', 'Fasite Supply Chain', 'fastsupply.ollogistic.com', 612);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
