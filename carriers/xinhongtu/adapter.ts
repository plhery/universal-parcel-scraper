import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Xinhongtu International Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('xinhongtu', 'Xinhongtu International Logistics', 'xhtexp.ollogistic.com', 1742);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
