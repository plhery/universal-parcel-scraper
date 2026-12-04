import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** PidoBox's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'pidobox', provider: 'PidoBox', host: 'pidobox.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
