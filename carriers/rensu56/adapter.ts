import { lanqiaoPageAdapter, type LanqiaoPageTenant } from '../xmlxswl/lanqiaoPage.js';
import { rensu56Stage, statusMap } from './status.js';

/** Rensu Logistics (仁速物流) on Lanqiao's tracking platform, under the company id its site's 物流查询 link opens. */
export const RENSU56: LanqiaoPageTenant = { carrier: 'rensu56', provider: 'Rensu Logistics', companyId: '90875', stage: rensu56Stage, statusMap };

export const adapter = lanqiaoPageAdapter(RENSU56);
