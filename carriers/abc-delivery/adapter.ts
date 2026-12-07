import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** ABC Delivery's tenant of CXT Software's RapidShip portal, which its site links for login and delivery orders. */
export const TENANT: RapidShipTenant = {
  carrier: 'abc-delivery', provider: 'ABC Delivery', origin: 'https://05570.cxtsoftware.net', zone: 'America/Denver',
};

export const adapter = rapidShipAdapter(TENANT);
