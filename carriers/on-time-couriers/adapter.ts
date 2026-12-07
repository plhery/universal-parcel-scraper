import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** On Time Couriers' tenant of CXT Software's RapidShip portal, which its site links as its courier client portal. */
export const TENANT: RapidShipTenant = {
  carrier: 'on-time-couriers', provider: 'On Time Couriers', origin: 'https://ontimecouriers.cxtsoftware.net', zone: 'America/Chicago',
};

export const adapter = rapidShipAdapter(TENANT);
