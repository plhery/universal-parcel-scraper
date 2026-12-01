import type { AdapterFactory } from '../../core/adapter/index.js';
import { itdidaAdapter, itdidaPlainTenant } from '../whwdt/itdida.js';

/** Xinhang Supply Chain's ITDIDA tenant, read as the platform's reply; no number layout or wording of its own has been seen. */
export const TENANT = itdidaPlainTenant('xinhang-supply-chain', 'Xinhang Supply Chain', 'xhl.itdida.com');

export const adapter: AdapterFactory = itdidaAdapter(TENANT);
