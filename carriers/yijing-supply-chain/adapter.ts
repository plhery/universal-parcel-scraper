import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yijing Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yijing-supply-chain', 'Yijing Supply Chain', 'yjgyl.ollogistic.com', 851);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
