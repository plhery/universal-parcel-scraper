import { wbprotrkAdapter, type WbprotrkTenant } from '../numark-transportation/wbprotrk.js';

/** WCS Distribution's PRO trace on its own host. No row of it has been seen, so no wording has a stage. */
export const tenant: WbprotrkTenant = {
  provider: 'wcs-distribution', name: 'WCS Distribution', tracker: 'http://www.wcsdistribution.com/cgi-bin/wbprotrk', stage: () => undefined,
};

export const adapter = wbprotrkAdapter(tenant);
