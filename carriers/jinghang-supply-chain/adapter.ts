import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jinghang Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jinghang-supply-chain', 'Jinghang Supply Chain', 'jhsupplychain.ollogistic.com', 215);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
