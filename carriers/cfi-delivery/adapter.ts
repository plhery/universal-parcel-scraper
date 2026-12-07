import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** CFI Delivery's tenant of CXT Software's RapidShip portal, which its client login page links. */
export const TENANT: RapidShipTenant = {
  carrier: 'cfi-delivery', provider: 'CFI Delivery', origin: 'https://03570.cxtsoftware.net', zone: 'America/Chicago',
};

export const adapter = rapidShipAdapter(TENANT);
