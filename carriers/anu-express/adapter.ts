import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * ANU Express on Changyunda's FlowLink system: tenant `anukd` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const ANU_EXPRESS: FlowLinkSite = {
  carrier: 'anu-express',
  provider: 'ANU Express',
  tenant: 'anukd',
  page: 'https://www.anukd.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(ANU_EXPRESS);
