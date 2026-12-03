import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** TWB's ITDIDA tenant, which its site's tracking page asks; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('twb', 'TWB', 'twbgo.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
