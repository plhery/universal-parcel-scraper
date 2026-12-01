import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Huanxing Suda's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('huanxing-suda', 'Huanxing Suda', 'hxsdazs.ollogistic.com', 1969);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
