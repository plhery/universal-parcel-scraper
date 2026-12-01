import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'freightzy', provider: 'freightzy', name: 'Freightzy', origin: 'https://freightzy.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
