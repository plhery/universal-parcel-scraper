import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Longmo International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('longmo-supply-chain', 'Longmo International Supply Chain', 'lfds168.ollogistic.com', 1644);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
