import { outtrackAdapter, type OuttrackTenant } from './outtrack.js';
import { statusMap } from './status.js';

/**
 * HYE International Logistics on the 跨境V5 TMS: the guest page its site links, and the API base that page's config names.
 * Its status rows carry the parcel's destination as their station wherever they are made.
 */
export const HYE: OuttrackTenant = {
  carrier: 'hye', provider: 'HYE International Logistics',
  page: 'https://tms.hyexp.net/outtrack?companyId=34&companyNo=HYE',
  api: 'https://vip.hyeline.net/tms-saas-oms/', companyId: '34', companyNo: 'HYE', queryType: '1',
  statusMap, destinationStations: true,
};

export const adapter = outtrackAdapter(HYE);
