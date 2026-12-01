import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * LONGCPS on Changyunda's FlowLink system: tenant `longcps` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const LONGCPS: FlowLinkSite = {
  carrier: 'longcps',
  provider: 'LONGCPS',
  tenant: 'longcps',
  page: 'https://www.longcps.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(LONGCPS);
