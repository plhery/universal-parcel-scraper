import { yuntisoftAdapter, type YuntisoftTenant } from '../vanj-express/yuntisoft.js';

/** SLKD on YUNTISOFT's forwarder system: the tenant host its site links for tracking. */
export const SLKD: YuntisoftTenant = { carrier: 'slkd', provider: 'SLKD', host: 'slkd56.ytdns.net:5656' };

export const adapter = yuntisoftAdapter(SLKD);
