import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Zhuoxun Cross-border Logistics's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('zhuoxun-cross-border', 'Zhuoxun Cross-border Logistics', 'zxkj56.ollogistic.com', 3488);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
