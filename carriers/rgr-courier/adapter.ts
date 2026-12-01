import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** RGR Courier's portal on Ship Logic: the provider id its provider directory gives `rgr.shiplogic.com`. */
export const PORTAL: ShipLogicTenant = { carrier: 'rgr-courier', provider: 'RGR Courier', providerId: 28, api: 'api.shiplogic.com' };

// No recognition: no public waybill shows RGR Courier's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
