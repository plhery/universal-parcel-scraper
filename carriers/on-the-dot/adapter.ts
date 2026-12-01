import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** On the Dot's portal on Ship Logic: the provider id its provider directory gives `onthedot.shiplogic.com`. */
export const PORTAL: ShipLogicTenant = { carrier: 'on-the-dot', provider: 'On the Dot', providerId: 309, api: 'api.shiplogic.com' };

// No recognition: no public waybill shows On the Dot's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
