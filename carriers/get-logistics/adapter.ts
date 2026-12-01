import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'get-logistics', provider: 'get-logistics', name: 'GET Logistics', origin: 'https://getlogistics.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
