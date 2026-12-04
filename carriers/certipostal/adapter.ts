import { fivePostalAdapter, type FivePostalTenant } from './fivepostal.js';
import { administrativeScans, scanStages } from './status.js';

/** Certipostal's FivePostal tenant: the page its tracking form opens and the API that page reads. */
export const TENANT: FivePostalTenant = {
  carrier: 'certipostal', provider: 'Certipostal',
  host: 'certipostal.fivesoftcolombia.com', api: 'certi2.api.fivesoftcolombia.com',
  stages: scanStages, administrative: administrativeScans,
};

export const adapter = fivePostalAdapter(TENANT);
