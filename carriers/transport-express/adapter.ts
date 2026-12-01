import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'transport-express', provider: 'transport-express', name: 'Transport Express', origin: 'https://transportexpress.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
