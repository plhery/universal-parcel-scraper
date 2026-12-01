import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Sing Express on Changyunda's FlowLink system: tenant `singexpress` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const SINGEXPRESS: FlowLinkSite = {
  carrier: 'singexpress',
  provider: 'Sing Express',
  tenant: 'singexpress',
  page: 'http://www.singexpress.sg/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(SINGEXPRESS);
