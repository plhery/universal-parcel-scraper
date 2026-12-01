import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jisuhang Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jisuhang-supply-chain', 'Jisuhang Supply Chain', 'jshexpress.ollogistic.com', 2852);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
