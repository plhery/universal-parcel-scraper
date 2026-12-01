import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** Wanguo Youlian International Logistics's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('wanguo-youlian', 'Wanguo Youlian International Logistics', 'wgyl.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
