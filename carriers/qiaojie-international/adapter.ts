import { outtrackAdapter, type OuttrackTenant } from '../hye/outtrack.js';
import { statusMap } from './status.js';

/**
 * Qiaojie International Logistics on HYE's 跨境V5 TMS: its guest page on its own host, whose config names HYE's API
 * base. The two firms share the company id and are told apart by the company code. Its status rows carry the parcel's
 * destination as their station wherever they are made, and every row is on China's clock, the American rounds too.
 */
export const QIAOJIE: OuttrackTenant = {
  carrier: 'qiaojie-international', provider: 'Qiaojie International Logistics',
  page: 'https://tms.qiaojiexp.net/outtrack?companyId=34&companyNo=QIL',
  api: 'https://vip.hyeline.net/tms-saas-oms/', companyId: '34', companyNo: 'QIL', queryType: '1',
  statusMap, destinationStations: true, zone: 'Asia/Shanghai',
};

export const adapter = outtrackAdapter(QIAOJIE);
