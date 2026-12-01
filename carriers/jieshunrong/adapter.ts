import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Jieshunrong Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('jieshunrong', 'Jieshunrong Logistics', 'jsr56.ollogistic.com', 1952);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
