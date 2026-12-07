import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Pearl Transportation & Logistics' tenant of CXT Software's RapidShip portal, which its site links for customer login. */
export const TENANT: RapidShipTenant = {
  carrier: 'pearl-transportation', provider: 'Pearl Transportation & Logistics', origin: 'https://pearltrans.cxtsoftware.net', zone: 'America/Los_Angeles',
};

export const adapter = rapidShipAdapter(TENANT);
