import { fivePostalAdapter, type FivePostalTenant } from '../certipostal/fivepostal.js';
import { administrativeScans, scanStages } from './status.js';

/** Pronto Envíos's FivePostal tenant: the page its tracking form opens and the API that page reads. */
export const TENANT: FivePostalTenant = {
  carrier: 'pronto-envios', provider: 'Pronto Envíos',
  host: 'prontoenvios.fivesoftcolombia.com', api: 'api.prontoenvios.fivesoft.com.co',
  stages: scanStages, administrative: administrativeScans,
};

export const adapter = fivePostalAdapter(TENANT);
