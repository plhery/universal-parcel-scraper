import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** BNM Logistics's Courier Navigator host, which its tracking page searches. */
export const BNM_LOGISTICS: NavigatorTenant = { carrier: 'bnm-logistics', name: 'BNM Logistics', host: 'bnmlogistics.couriernavigator-secure.com' };

export const normalizeBnmLogisticsNumber = (raw: string): string => navigatorNumber(BNM_LOGISTICS, raw);

export const parseBnmLogistics = (body: string, raw: string): CarrierResult => parseNavigator(BNM_LOGISTICS, body, raw);
