import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Fuyingda Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('fuyingda-supply-chain', 'Fuyingda Supply Chain', 'fyd.ollogistic.com', 1211);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
