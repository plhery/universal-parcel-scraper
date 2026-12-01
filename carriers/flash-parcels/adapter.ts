import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** Flash Parcels's portal on Ship Logic: the provider id its provider directory gives `flashparcels.shiplogic.com`. */
export const PORTAL: ShipLogicTenant = { carrier: 'flash-parcels', provider: 'Flash Parcels', providerId: 17, api: 'api.shiplogic.com' };

// No recognition: no public waybill shows Flash Parcels's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
