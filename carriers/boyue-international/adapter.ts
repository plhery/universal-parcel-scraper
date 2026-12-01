import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Boyue International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('boyue-international', 'Boyue International Logistics', 'bygj.ollogistic.com', 956);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
