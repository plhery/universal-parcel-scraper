import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Shanghai Liangu Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('liangu-supply-chain', 'Shanghai Liangu Supply Chain', 'gym198300.ollogistic.com', 3422);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
