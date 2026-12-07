import { PROVIDER, ZONE } from './parser.js';
import { rapidShipAdapter, rapidShipLookup, rapidShipPage, type RapidShipTenant } from './rapidship.js';

/** WPX's tenant of CXT Software's RapidShip portal, over HTTPS. */
export const WPX: RapidShipTenant = { carrier: 'wpx', provider: PROVIDER, origin: 'https://01000.cxtsoftware.net', zone: ZONE };
export const ORIGIN = WPX.origin;
export const PAGE = rapidShipPage(WPX);
export const LOOKUP = rapidShipLookup(WPX);

export const adapter = rapidShipAdapter(WPX);
