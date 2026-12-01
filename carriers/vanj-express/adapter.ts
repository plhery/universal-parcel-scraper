import { yuntisoftAdapter, type YuntisoftTenant } from './yuntisoft.js';

/** VANJ Express on YUNTISOFT's forwarder system: the tenant host its site links for tracking. */
export const VANJ_EXPRESS: YuntisoftTenant = { carrier: 'vanj-express', provider: 'VANJ Express', host: 'vanjexpress.ytdns.net' };

export const adapter = yuntisoftAdapter(VANJ_EXPRESS);
