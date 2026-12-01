import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xuanlongxiang International's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xuanlongxiang', 'Xuanlongxiang International', 'xlxy56.ollogistic.com', 289);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
