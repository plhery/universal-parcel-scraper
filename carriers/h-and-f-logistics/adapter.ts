import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'h-and-f-logistics', provider: 'h-and-f-logistics', name: 'H&F Logistics', origin: 'https://hflog.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
