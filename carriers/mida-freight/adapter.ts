import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Mida Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('mida-freight', 'Mida Freight', 'szmida.ollogistic.com', 84);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
