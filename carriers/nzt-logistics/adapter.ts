import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * NZT Logistics on Changyunda's FlowLink system: tenant `nztexpress` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const NZT_LOGISTICS: FlowLinkSite = {
  carrier: 'nzt-logistics',
  provider: 'NZT Logistics',
  tenant: 'nztexpress',
  page: 'https://www.nztexpress.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(NZT_LOGISTICS);
