import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huayang Rongsheng Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huayang-rongsheng', 'Huayang Rongsheng Supply Chain', 'ywhygj.ollogistic.com', 3470);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
