import { helgasysAdapter, type HelgasysTenant } from './helgasys.js';

/** Smart Cargo Express's Helgasys host, where the ProCarga Colombia host its site links now leads. */
export const TENANT: HelgasysTenant = { carrier: 'smart-cargo-express', provider: 'Smart Cargo Express', host: 'smartcargo.helgasys.com' };

export const adapter = helgasysAdapter(TENANT);
