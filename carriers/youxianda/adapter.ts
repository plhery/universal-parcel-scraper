import type { AdapterFactory } from '../../core/adapter/index.js';
import { ollogisticAdapter, ollogisticPlainTenant } from '../kuqi/ollogistic.js';

/** Youxianda International Supply Chain's ollogistic tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = ollogisticPlainTenant('youxianda', 'Youxianda International Supply Chain', 'yxdgj.ollogistic.com', 3085);

export const adapter: AdapterFactory = ollogisticAdapter(TENANT);
