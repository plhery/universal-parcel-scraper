import { lanqiaoPageAdapter, type LanqiaoPageTenant } from '../xmlxswl/lanqiaoPage.js';
import { gdjida56Stage, statusMap } from './status.js';

/** Jida Logistics (继达物流) on Lanqiao's tracking platform, under the company id its site's 运单查询 link opens. */
export const GDJIDA56: LanqiaoPageTenant = { carrier: 'gdjida56', provider: 'Jida Logistics', companyId: '85253', stage: gdjida56Stage, statusMap };

export const adapter = lanqiaoPageAdapter(GDJIDA56);
