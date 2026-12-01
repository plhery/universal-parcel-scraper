import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: '1-best-logistics', provider: '1-best-logistics', name: '1 Best Logistics', origin: 'https://1bestlogistics.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
