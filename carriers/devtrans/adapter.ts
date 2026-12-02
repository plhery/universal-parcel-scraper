import { yutengAdapter, type YutengTenant } from '../europai/yuteng.js';

/** Devtrans on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const DEVTRANS: YutengTenant = {
  carrier: 'devtrans', provider: 'Devtrans',
  page: 'http://47.96.13.186:5001/#/tracking', api: 'http://47.96.13.186:8000/',
};

export const adapter = yutengAdapter(DEVTRANS);
