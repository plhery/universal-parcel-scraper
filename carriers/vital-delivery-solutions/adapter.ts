import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Vital Delivery Solutions' tenant of CXT Software's RapidShip portal, which its site links for customer login. */
export const TENANT: RapidShipTenant = {
  carrier: 'vital-delivery-solutions', provider: 'Vital Delivery Solutions', origin: 'https://01110.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
