import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** Hanghui Logistics's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('hanghui-logistics', 'Hanghui Logistics', 'hhu.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
