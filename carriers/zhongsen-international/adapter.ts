import type { AdapterFactory } from '../../core/adapter/index.js';
import { t6Adapter, t6PlainTenant } from '../eudore/t6.js';

/** Zhongsen International Logistics's T6 tenant, read as the platform's reply; no wording of its own has been seen. */
export const TENANT = t6PlainTenant('zhongsen-international', 'Zhongsen International Logistics', 'https://zsgj.t6soft.com');

export const adapter: AdapterFactory = t6Adapter(TENANT);
