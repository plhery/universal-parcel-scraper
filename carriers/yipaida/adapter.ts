import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Yipaida International Freight's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('yipaida', 'Yipaida International Freight', 'ypdexp.ollogistic.com', 1256);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
