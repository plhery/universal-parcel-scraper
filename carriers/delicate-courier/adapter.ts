import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** Delicate Courier's portal on Ship Logic: the provider id its provider directory gives `portal.delicatecourier.co.za`. */
export const PORTAL: ShipLogicTenant = { carrier: 'delicate-courier', provider: 'Delicate Courier', providerId: 35, api: 'api.portal.delicatecourier.co.za' };

// No recognition: no public waybill shows Delicate Courier's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
