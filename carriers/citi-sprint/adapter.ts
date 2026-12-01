import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** Citi-Sprint's portal on Ship Logic: the provider id its provider directory gives `portal.citisprint.co.za`. */
export const PORTAL: ShipLogicTenant = { carrier: 'citi-sprint', provider: 'Citi-Sprint', providerId: 39, api: 'api.portal.citisprint.co.za' };

// No recognition: no public waybill shows Citi-Sprint's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
