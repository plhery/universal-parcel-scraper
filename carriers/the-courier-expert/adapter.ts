import { helgasysAdapter, type HelgasysTenant } from '../smart-cargo-express/helgasys.js';

/** The Courier Expert's Helgasys host, which serves its tracking page and the search the page's script makes. */
export const TENANT: HelgasysTenant = { carrier: 'the-courier-expert', provider: 'The Courier Expert', host: 'thecourierexpert.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
