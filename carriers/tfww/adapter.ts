import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'tfww', provider: 'tfww', name: 'TFWW', origin: 'https://tfww.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
