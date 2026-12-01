import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'kass-logistics', provider: 'kass-logistics', name: 'KASS Logistics', origin: 'https://kasslogistics.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
