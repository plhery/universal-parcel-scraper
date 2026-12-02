import { yutengAdapter, type YutengTenant } from '../europai/yuteng.js';

/** NPE on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const NANPENG: YutengTenant = {
  carrier: 'nanpeng-international', provider: 'NPE',
  page: 'http://47.107.103.136:5001/#/tracking', api: 'http://47.107.103.136:8000/',
};

export const adapter = yutengAdapter(NANPENG);
