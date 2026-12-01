import { outtrackAdapter, type OuttrackTenant } from '../hye/outtrack.js';

/** JR International on the 跨境V5 TMS: the guest page its site links, and the API base that page's config names. */
export const JR_INTERNATIONAL: OuttrackTenant = {
  carrier: 'jr-international', provider: 'JR International',
  page: 'http://39.108.124.3:20000/outtrack?companyId=32',
  api: 'http://39.108.124.3:21000/tms-saas-all/', companyId: '32', queryType: '99',
};

export const adapter = outtrackAdapter(JR_INTERNATIONAL);
