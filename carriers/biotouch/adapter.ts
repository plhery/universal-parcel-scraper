import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** BioTouch's tenant of CXT Software's RapidShip portal, which its sites link for courier customers. */
export const TENANT: RapidShipTenant = {
  carrier: 'biotouch', provider: 'BioTouch', origin: 'https://03280.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
