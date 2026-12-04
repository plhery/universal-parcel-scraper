import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Janak Logistics's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'janak-logistics', provider: 'Janak Logistics', host: 'janaklogistics.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
