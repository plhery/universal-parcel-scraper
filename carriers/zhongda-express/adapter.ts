import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Zhongda Express on Changyunda's FlowLink system: tenant `zhongda` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const ZHONGDA_EXPRESS: FlowLinkSite = {
  carrier: 'zhongda-express',
  provider: 'Zhongda Express',
  tenant: 'zhongda',
  page: 'https://www.zhongdaexpress.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(ZHONGDA_EXPRESS);
