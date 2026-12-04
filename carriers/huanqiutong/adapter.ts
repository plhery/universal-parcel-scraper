import { yutengAdapter, type YutengTenant } from '../europai/yuteng.js';

/** Huanqiutong (环球通) on 宇腾's member system: the tracking page its site links, and the API base that page's config names. */
export const HUANQIUTONG: YutengTenant = {
  carrier: 'huanqiutong', provider: 'HUANQIUTONG',
  page: 'http://47.112.98.253:5007/#/tracking', api: 'http://47.112.98.253:8007/',
};

export const adapter = yutengAdapter(HUANQIUTONG);
