import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** MGC's tenant of CXT Software's RapidShip portal, which its site links for order tracking. */
export const TENANT: RapidShipTenant = {
  carrier: 'mgc', provider: 'MGC', origin: 'https://03290.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
