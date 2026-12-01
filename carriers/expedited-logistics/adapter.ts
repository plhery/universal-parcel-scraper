import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'expedited-logistics', provider: 'expedited-logistics', name: 'Expedited Logistics', origin: 'https://expedited-logistics.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
