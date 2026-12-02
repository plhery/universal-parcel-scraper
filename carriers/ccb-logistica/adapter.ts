import type { AdapterFactory } from '../../core/adapter/index.js';
import { courierPortalAdapter, courierPortalWordingStage, type CourierPortalTenant } from '../logisimple/portal.js';

/** CCB Logística's tenant of ENOVO TMS's courier portal; no state name of its own has been seen, so the shared wording rules stage its scans. */
export const TENANT: CourierPortalTenant = {
  carrier: 'ccb-logistica', provider: 'CCB Logística', origin: 'https://ccblogistica.pt',
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit CCB Logística shipment code',
  stage: courierPortalWordingStage,
};

export const adapter: AdapterFactory = courierPortalAdapter(TENANT);
