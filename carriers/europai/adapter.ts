import { yutengAdapter, type YutengTenant } from './yuteng.js';

/** Europai on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const EUROPAI: YutengTenant = {
  carrier: 'europai', provider: 'Europai',
  page: 'http://tghcms.yutengsoft.cc/#/tracking', api: 'http://8.218.8.156:8009/',
};

export const adapter = yutengAdapter(EUROPAI);
