import type { AdapterFactory } from '../../core/adapter/index.js';
import { courierPortalAdapter, courierPortalWordingStage, type CourierPortalTenant } from '../logisimple/portal.js';

/** Transsourense's tenant of ENOVO TMS's courier portal; no state name of its own has been seen, so the shared wording rules stage its scans. */
export const TENANT: CourierPortalTenant = {
  carrier: 'transsourense', provider: 'Transsourense', origin: 'https://transsourense.pt',
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Transsourense shipment code',
  stage: courierPortalWordingStage,
};

export const adapter: AdapterFactory = courierPortalAdapter(TENANT);
