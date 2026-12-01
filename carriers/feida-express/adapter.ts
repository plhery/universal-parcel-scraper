import { flowlinkAdapter, type FlowLinkSite } from '../jdxexpress/flowlink.js';
import { statusMap } from './status.js';

/**
 * Feida Express on Changyunda's FlowLink system: tenant `feida` and its tracking page. None of its rows has been seen, so
 * they keep their wall clocks alone.
 */
export const FEIDA_EXPRESS: FlowLinkSite = {
  carrier: 'feida-express',
  provider: 'Feida Express',
  tenant: 'feida',
  page: 'https://www.fdsf.ca/select.html',
  statusMap,
};

export const adapter = flowlinkAdapter(FEIDA_EXPRESS);
