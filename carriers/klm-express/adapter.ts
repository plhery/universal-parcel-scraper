import { shipLogicAdapter, type ShipLogicTenant } from '../mte-xpress/shiplogic.js';

/** KLM Express's portal on Ship Logic: the provider id its provider directory gives `portal.klmexpress.co.za`. */
export const PORTAL: ShipLogicTenant = { carrier: 'klm-express', provider: 'KLM Express', providerId: 19, api: 'api.portal.klmexpress.co.za' };

// No recognition: no public waybill shows KLM Express's reference shape.
export const adapter = shipLogicAdapter(PORTAL);
