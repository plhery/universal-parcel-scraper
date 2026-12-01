import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** Jiashite International Freight's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('jiashite', 'Jiashite International Freight', 'just.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
