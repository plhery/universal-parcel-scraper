import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Rapimex's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'rapimex', provider: 'Rapimex', host: 'rapimex.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
