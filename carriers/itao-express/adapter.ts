import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * iTao Express on Changyunda's FlowLink system: tenant `itaoexpress` and its tracking page. No row says which
 * clock it is written on, so they keep their wall clocks alone.
 */
export const ITAO_EXPRESS: FlowLinkSite = {
  carrier: 'itao-express',
  provider: 'iTao Express',
  tenant: 'itaoexpress',
  page: 'https://www.itaoexpress.com/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(ITAO_EXPRESS);
