import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Hengtong Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hengtong-supply-chain', 'Hengtong Supply Chain', 'ht.ollogistic.com', 78);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
