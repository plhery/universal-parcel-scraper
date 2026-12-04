import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Yegati's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'yegati', provider: 'Yegati', host: 'yegati.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
