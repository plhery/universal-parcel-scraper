import { hyperionAdapter, type HyperionTenant } from '../mountain-movers/hyperion.js';

export const TENANT: HyperionTenant = { id: 'associated-logistics-group', provider: 'associated-logistics-group', name: 'Associated Logistics Group', origin: 'https://associatedlogisticsgroup.hyperiontms.com' };

export const adapter = hyperionAdapter(TENANT);
