import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * XFly Express on Changyunda's FlowLink system: tenant `xflyexpress` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const XFLY_EXPRESS: FlowLinkSite = {
  carrier: 'xfly-express',
  provider: 'XFly Express',
  tenant: 'xflyexpress',
  page: 'https://www.xflyexpress.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(XFLY_EXPRESS);
