import { yuntisoftAdapter, type YuntisoftTenant } from '../vanj-express/yuntisoft.js';

/** XLTY56 on YUNTISOFT's forwarder system: the tenant host its site links for tracking. */
export const XLTY56: YuntisoftTenant = { carrier: 'xlty56', provider: 'XLTY56', host: 'xlty56.ytdns.net:5656' };

export const adapter = yuntisoftAdapter(XLTY56);
