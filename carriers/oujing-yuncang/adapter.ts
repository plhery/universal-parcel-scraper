import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** Oujing Yuncang International Logistics's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('oujing-yuncang', 'Oujing Yuncang International Logistics', 'ojyc.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
