import { outtrackAdapter, type OuttrackTenant } from '../hye/outtrack.js';

/** Lucky Sky on the 跨境V5 TMS: the guest page its site links, and the API base that page's config names. */
export const LUCKY_SKY: OuttrackTenant = {
  carrier: 'lucky-sky', provider: 'Lucky Sky',
  page: 'https://tms.hkluckysky.com/outtrack?companyId=47',
  api: 'https://vip.hkluckysky.com/tms-saas-all/', companyId: '47', queryType: '99',
};

export const adapter = outtrackAdapter(LUCKY_SKY);
