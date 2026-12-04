import { fivePostalAdapter, type FivePostalTenant } from '../certipostal/fivepostal.js';
import { administrativeScans, scanStages } from './status.js';

/** Transportes Chevalier's FivePostal tenant: the page its guest form opens and the API that page reads. */
export const TENANT: FivePostalTenant = {
  carrier: 'transportes-chevalier', provider: 'Transportes Chevalier',
  host: 'chevalier.fivesoft.com.co', api: 'api.chevalier.fivesoft.com.co',
  stages: scanStages, administrative: administrativeScans,
};

export const adapter = fivePostalAdapter(TENANT);
