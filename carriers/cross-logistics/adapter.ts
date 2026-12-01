import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'cross-logistics', provider: 'cross-logistics', name: 'Cross Logistics', origin: 'https://crosslogisticsllc.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
