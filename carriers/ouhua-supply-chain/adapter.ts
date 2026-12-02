import { yutengAdapter, type YutengTenant } from '../europai/yuteng.js';

/** CNOH on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const OUHUA: YutengTenant = {
  carrier: 'ouhua-supply-chain', provider: 'CNOH',
  page: 'http://47.98.120.44:5001/#/tracking', api: 'http://47.98.120.44:8000/',
};

export const adapter = yutengAdapter(OUHUA);
