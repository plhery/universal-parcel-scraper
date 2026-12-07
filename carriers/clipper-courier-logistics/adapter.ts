import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Clipper Courier Logistics' tenant of CXT Software's RapidShip portal, which its site links for order entry. */
export const TENANT: RapidShipTenant = {
  carrier: 'clipper-courier-logistics', provider: 'Clipper Courier Logistics', origin: 'https://03370.cxtsoftware.net', zone: 'America/New_York',
};

export const adapter = rapidShipAdapter(TENANT);
