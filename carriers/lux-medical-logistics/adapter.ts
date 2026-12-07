import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** Lux Medical Logistics' tenant of CXT Software's RapidShip portal, which its site links as its customer portal. */
export const TENANT: RapidShipTenant = {
  carrier: 'lux-medical-logistics', provider: 'Lux Medical Logistics', origin: 'https://04480.cxtsoftware.net', zone: 'America/Chicago',
};

export const adapter = rapidShipAdapter(TENANT);
