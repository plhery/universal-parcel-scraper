import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Yifanus on Changyunda's FlowLink system: tenant `yifanus` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const YIFANUS: FlowLinkSite = {
  carrier: 'yifanus',
  provider: 'Yifanus',
  tenant: 'yifanus',
  page: 'https://www.yifanus.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(YIFANUS);
