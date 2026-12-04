import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Latino Pack's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'latino-pack', provider: 'Latino Pack', host: 'latinoamericapack.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
