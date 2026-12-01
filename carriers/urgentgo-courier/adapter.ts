import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** UrgentGo's portal on Ship Logic: the provider id its provider directory gives `portal.urgentgocourier.co.za`. */
export const PORTAL: ShipLogicTenant = { carrier: 'urgentgo-courier', provider: 'UrgentGo', providerId: 77, api: 'api.portal.urgentgocourier.co.za' };

// No recognition: no public waybill shows UrgentGo's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
