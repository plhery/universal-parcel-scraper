import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Go Up Express's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'go-up-express', provider: 'Go Up Express', host: 'goupexpress.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
