import { yuntisoftAdapter, type YuntisoftTenant } from '../vanj-express/yuntisoft.js';

/** Renxin Logistics (上海任鑫物流) on YUNTISOFT's forwarder system: the tenant host its site links for tracking. */
export const RENXIN_LOGISTICS: YuntisoftTenant = { carrier: 'renxin-logistics', provider: 'Renxin Logistics', host: 'shrx56.ytdns.net' };

export const adapter = yuntisoftAdapter(RENXIN_LOGISTICS);
