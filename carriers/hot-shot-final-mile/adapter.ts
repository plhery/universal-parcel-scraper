import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/**
 * Hot Shot Final Mile's tenants of CXT Software's RapidShip portal, one per market, where its site sends its courier
 * customers: Houston's, Dallas' and the one Austin and San Antonio share.
 */
export const TENANT: RapidShipTenant = {
  carrier: 'hot-shot-final-mile', provider: 'Hot Shot Final Mile', origin: 'https://00090.cxtsoftware.net',
  others: ['https://01100.cxtsoftware.net', 'https://01350.cxtsoftware.net'], zone: 'America/Chicago',
};

export const adapter = rapidShipAdapter(TENANT);
