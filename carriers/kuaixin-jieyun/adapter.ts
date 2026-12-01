import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Kuaixin Jieyun Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('kuaixin-jieyun', 'Kuaixin Jieyun Supply Chain', 'kxjy56.ollogistic.com', 992);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
