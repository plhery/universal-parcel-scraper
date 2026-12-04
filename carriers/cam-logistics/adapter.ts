import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** Cam Logistics's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'cam-logistics', provider: 'Cam Logistics', host: 'camlogistics.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
