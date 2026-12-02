import { niumaiAdapter, type NiumaiTenant } from './niumai.js';

/** Yicheng International on Niumai's order system: its tracking page, and the API base that page's config names. */
export const YICHENG: NiumaiTenant = {
  carrier: 'ywycgj', provider: 'Yicheng International',
  page: 'http://www.ywycgj.cn:8080/track.html', api: 'http://47.110.254.43:3000/api/',
};

export const adapter = niumaiAdapter(YICHENG);
