import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Yunfei Express on Changyunda's FlowLink system: tenant `yunfeiexpress` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const YUNFEI_EXPRESS: FlowLinkSite = {
  carrier: 'yunfei-express',
  provider: 'Yunfei Express',
  tenant: 'yunfeiexpress',
  page: 'http://www.yunfeiexpress.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(YUNFEI_EXPRESS);
