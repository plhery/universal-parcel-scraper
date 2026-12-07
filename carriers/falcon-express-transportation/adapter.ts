import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Falcon Express Transportation's tenant of CXT Software's RapidShip portal, which its site links as its portal. */
export const TENANT: RapidShipTenant = {
  carrier: 'falcon-express-transportation', provider: 'Falcon Express Transportation', origin: 'https://01250.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
