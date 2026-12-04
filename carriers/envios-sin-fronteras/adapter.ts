import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Envíos Sin Fronteras's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'envios-sin-fronteras', provider: 'Envíos Sin Fronteras', host: 'enviossinfronteras.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
