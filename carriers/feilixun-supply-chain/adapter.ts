import { yutengAdapter, type YutengTenant } from '../europai/yuteng.js';

/** FLEX (飞利迅) on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const FEILIXUN: YutengTenant = {
  carrier: 'feilixun-supply-chain', provider: 'FLEX',
  page: 'http://112.74.110.252:5003/#/tracking', api: 'http://112.74.110.252:8002/',
};

export const adapter = yutengAdapter(FEILIXUN);
