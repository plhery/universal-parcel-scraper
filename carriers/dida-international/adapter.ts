import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** DIDA International Logistics's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('dida-international', 'DIDA International Logistics', 'dda.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
