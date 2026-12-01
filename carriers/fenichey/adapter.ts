import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'fenichey', provider: 'fenichey', name: 'Fenichey', origin: 'https://fenichey.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
