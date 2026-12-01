import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Youdao International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('youdao-supply-chain', 'Youdao International Supply Chain', 'fdex.ollogistic.com', 2464);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
