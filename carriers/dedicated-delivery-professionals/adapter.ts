import { wbprotrkAdapter, type WbprotrkTenant } from '../numark-transportation/wbprotrk.js';

/** Dedicated Delivery Professionals's PRO trace on its own host. No row of it has been seen, so no wording has a stage. */
export const tenant: WbprotrkTenant = {
  provider: 'dedicated-delivery-professionals', name: 'Dedicated Delivery Professionals', tracker: 'https://my.ddpddl.com/cgi-bin/wbprotrk', stage: () => undefined,
};

export const adapter = wbprotrkAdapter(tenant);
