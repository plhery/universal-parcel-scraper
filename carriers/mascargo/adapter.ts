import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** MasCargo's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'mascargo', provider: 'MasCargo', host: 'mascargo.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
