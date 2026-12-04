import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Aero Puerta's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'aero-puerta', provider: 'Aero Puerta', host: 'aeropuerta.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
