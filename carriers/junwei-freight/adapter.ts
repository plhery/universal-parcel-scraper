import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Junwei International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('junwei-freight', 'Junwei International Freight', 'jwgj-logistics.ollogistic.com', 924);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
