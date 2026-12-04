import { fivePostalAdapter, type FivePostalTenant } from '../certipostal/fivepostal.js';

/** Tax Belalcázar's FivePostal tenant: the page its shipments form opens and the API that page reads. */
export const TENANT: FivePostalTenant = {
  carrier: 'tax-belalcazar', provider: 'Tax Belalcázar',
  host: 'belalcazar.fivesoft.com.co', api: 'tbl.api.fivesoft.com.co',
};

export const adapter = fivePostalAdapter(TENANT);
