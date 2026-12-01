import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** Aranova Couriers's portal on Ship Logic: the provider id its provider directory gives `aranovacouriers.shiplogic.com`. */
export const PORTAL: ShipLogicTenant = { carrier: 'aranova-couriers', provider: 'Aranova Couriers', providerId: 18, api: 'api.shiplogic.com' };

// No recognition: no public waybill shows Aranova Couriers's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
