import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** MAP Transportation's tenant of CXT Software's RapidShip portal, which its site links for login and delivery tracking. */
export const TENANT: RapidShipTenant = {
  carrier: 'map-transportation', provider: 'MAP Transportation', origin: 'https://04090.cxtsoftware.net', zone: 'America/Chicago',
};

export const adapter = rapidShipAdapter(TENANT);
