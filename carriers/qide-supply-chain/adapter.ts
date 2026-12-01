import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Qide Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('qide-supply-chain', 'Qide Supply Chain', 'qdgyl.ollogistic.com', 1771);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
