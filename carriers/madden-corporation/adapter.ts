import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Madden Corporation's tenant of CXT Software's RapidShip portal, which its site links for placing and tracking orders. */
export const TENANT: RapidShipTenant = {
  carrier: 'madden-corporation', provider: 'Madden Corporation', origin: 'https://01640.cxtsoftware.net', zone: 'America/Los_Angeles',
};

export const adapter = rapidShipAdapter(TENANT);
