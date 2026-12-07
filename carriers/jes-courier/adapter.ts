import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** JES Courier's tenant of CXT Software's RapidShip portal, which its site links for customer login and signup. */
export const TENANT: RapidShipTenant = {
  carrier: 'jes-courier', provider: 'JES Courier', origin: 'https://02290.cxtsoftware.net', zone: 'America/Los_Angeles',
};

export const adapter = rapidShipAdapter(TENANT);
