import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Jiachen International Express on Changyunda's FlowLink system: tenant `jiachenexpress` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const JIACHEN_EXPRESS: FlowLinkSite = {
  carrier: 'jiachen-express',
  provider: 'Jiachen International Express',
  tenant: 'jiachenexpress',
  page: 'https://www.jiachenexpress.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(JIACHEN_EXPRESS);
