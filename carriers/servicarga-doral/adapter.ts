import { dlcAdapter, type DlcTenant } from './dlc.js';

/** ServiCarga Miami's tenant, the oldest on DLC, whose API is api-new. */
export const SERVICARGA: DlcTenant = { carrier: 'servicarga-doral', provider: 'ServiCarga Miami', api: 'https://api-new.logisticscargo.net' };

export const adapter = dlcAdapter(SERVICARGA);
