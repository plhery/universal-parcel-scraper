import { yutengAdapter, type YutengTenant } from '../europai/yuteng.js';

/** YTAD on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const YITONG_ANDA: YutengTenant = {
  carrier: 'yitong-anda', provider: 'YTAD',
  page: 'http://47.106.217.202:5010/#/tracking', api: 'http://47.106.217.202:8010/',
};

export const adapter = yutengAdapter(YITONG_ANDA);
