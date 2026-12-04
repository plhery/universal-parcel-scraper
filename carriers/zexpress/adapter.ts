import { fivePostalAdapter, type FivePostalTenant } from '../certipostal/fivepostal.js';

/** ZExpress's FivePostal tenant: the page its tracking form opens and the API that page reads. */
export const TENANT: FivePostalTenant = {
  carrier: 'zexpress', provider: 'ZExpress',
  host: 'zexpress.fivesoft.com.co', api: 'api.envientrega.fivesoft.com.co',
};

export const adapter = fivePostalAdapter(TENANT);
