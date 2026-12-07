import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Delivery Solutions of America's tenant of CXT Software's RapidShip portal, which its site links for order tracking. */
export const TENANT: RapidShipTenant = {
  carrier: 'delivery-solutions-of-america', provider: 'Delivery Solutions of America', origin: 'https://02600.cxtsoftware.net', zone: 'America/Chicago',
};

export const adapter = rapidShipAdapter(TENANT);
