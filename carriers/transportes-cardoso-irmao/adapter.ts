import type { AdapterFactory } from '../../core/adapter/index.js';
import { courierPortalAdapter, courierPortalWordingStage, type CourierPortalTenant } from '../logisimple/portal.js';

/** Transportes Cardoso & Irmão's tenant of ENOVO TMS's courier portal; no state name of its own has been seen, so the shared wording rules stage its scans. */
export const TENANT: CourierPortalTenant = {
  carrier: 'transportes-cardoso-irmao', provider: 'Transportes Cardoso & Irmão', origin: 'https://cardosoirmao.com',
  // The portal software's form examples and its other tenants' codes are twelve digits.
  layout: /^\d{12}$/, layoutMessage: 'Enter a twelve-digit Transportes Cardoso & Irmão shipment code',
  stage: courierPortalWordingStage,
};

export const adapter: AdapterFactory = courierPortalAdapter(TENANT);
