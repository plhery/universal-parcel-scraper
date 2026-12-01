import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huanya Baishi Cross-border Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huanya-baishi', 'Huanya Baishi Cross-border Logistics', '593651.ollogistic.com', 3595);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
