import type { AdapterFactory } from '../../core/adapter/index.js';
import { courierPortalAdapter, courierPortalWordingStage, type CourierPortalTenant } from '../logisimple/portal.js';

/** Gigantexpress's tenant of ENOVO TMS's courier portal; no state name of its own has been seen, so the shared wording rules stage its scans. */
export const TENANT: CourierPortalTenant = {
  carrier: 'gigantexpress', provider: 'Gigantexpress', origin: 'https://gigantexpress.pt', path: '/pt/acompanhar-envio',
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Gigantexpress shipment code',
  stage: courierPortalWordingStage,
};

export const adapter: AdapterFactory = courierPortalAdapter(TENANT);
