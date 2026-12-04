import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Xoom Cargo's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'xoom-cargo', provider: 'Xoom Cargo', host: 'enviosxoomcargo.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
