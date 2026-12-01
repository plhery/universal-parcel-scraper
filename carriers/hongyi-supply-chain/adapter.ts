import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Hongyi Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('hongyi-supply-chain', 'Hongyi Supply Chain', 'hongyi123.ollogistic.com', 981);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
