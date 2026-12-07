import { rapidShipAdapter, type RapidShipTenant } from '../wpx/rapidship.js';

/** One Hour Messenger's tenant of CXT Software's RapidShip portal, whose Quick Track page its site embeds. */
export const TENANT: RapidShipTenant = {
  carrier: 'one-hour-messenger', provider: 'One Hour Messenger', origin: 'https://00890.cxtsoftware.net', zone: 'America/Phoenix',
};

export const adapter = rapidShipAdapter(TENANT);
