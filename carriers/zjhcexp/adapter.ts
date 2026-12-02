/**
 * HC's (浙江禾辰货运代理有限公司) tracking page, `www.zjhcexp.com:8080/track.html`, is the guest tracker of Niumai's
 * 国际快递助手 order system, read by [niumai.ts](../ywycgj/niumai.ts) with the API base its page names.
 */
import { niumaiAdapter, type NiumaiTenant } from '../ywycgj/niumai.js';

export const HECHEN: NiumaiTenant = {
  carrier: 'zjhcexp', provider: 'Hechen Freight',
  page: 'http://www.zjhcexp.com:8080/track.html', api: 'http://47.111.153.161:3000/api/',
};

export const adapter = niumaiAdapter(HECHEN);
