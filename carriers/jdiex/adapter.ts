import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * JDIEX on Changyunda's FlowLink system: tenant `jdiex` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const JDIEX: FlowLinkSite = {
  carrier: 'jdiex',
  provider: 'JDIEX',
  tenant: 'jdiex',
  page: 'https://www.jdiex.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(JDIEX);
