import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** RTD Logistics' tenant of CXT Software's RapidShip portal, which its site links for customer login. */
export const TENANT: RapidShipTenant = {
  carrier: 'rtd-logistics', provider: 'RTD Logistics', origin: 'https://02350.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
