import type { AdapterFactory } from '../../core/adapter/index.js';
import { courierPortalAdapter, courierPortalWordingStage, type CourierPortalTenant } from '../logisimple/portal.js';

/** AVA Logistics's tenant of ENOVO TMS's courier portal; its public sample names the portal's usual states, which the shared wording rules stage. */
export const TENANT: CourierPortalTenant = {
  carrier: 'ava-logistics', provider: 'AVA Logistics', origin: 'https://logistics.avatrans.pt',
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit AVA Logistics shipment code',
  stage: courierPortalWordingStage,
};

export const adapter: AdapterFactory = courierPortalAdapter(TENANT);
