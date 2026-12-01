import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * CICI Air on Changyunda's FlowLink system: tenant `ciciair` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const CICIAIR: FlowLinkSite = {
  carrier: 'ciciair',
  provider: 'CICI Air',
  tenant: 'ciciair',
  page: 'https://www.ciciair.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(CICIAIR);
