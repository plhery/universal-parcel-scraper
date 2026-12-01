import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Big Express Australia on Changyunda's FlowLink system: tenant `bigexpress` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const BIGEXPRESS_AU: FlowLinkSite = {
  carrier: 'bigexpress-au',
  provider: 'Big Express Australia',
  tenant: 'bigexpress',
  page: 'https://www.bigexpress.com.au/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(BIGEXPRESS_AU);
