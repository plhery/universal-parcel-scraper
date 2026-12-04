import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** La Maga de los Envíos's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'la-maga-de-los-envios', provider: 'La Maga de los Envíos', host: 'lamagadelosenvios.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
