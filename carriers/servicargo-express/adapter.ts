import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** ServiCargo Express's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'servicargo-express', provider: 'ServiCargo Express', host: 'servicargoexpress.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
