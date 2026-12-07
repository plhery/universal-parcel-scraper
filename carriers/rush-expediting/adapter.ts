import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Rush Expediting's tenant of CXT Software's RapidShip portal, which its site links for order tracking. */
export const TENANT: RapidShipTenant = {
  carrier: 'rush-expediting', provider: 'Rush Expediting', origin: 'https://02870.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
