import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhaochi Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhaochi-supply-chain', 'Zhaochi Supply Chain', 'zcgyl.ollogistic.com', 435);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
