import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** Jiashun Hengtong International Freight's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('jiashun-hengtong', 'Jiashun Hengtong International Freight', 'jshoton.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
