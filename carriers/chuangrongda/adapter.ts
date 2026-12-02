import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Chuangrongda Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('chuangrongda', 'Chuangrongda Supply Chain', 'szcrd.ollogistic.com', 2268);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
