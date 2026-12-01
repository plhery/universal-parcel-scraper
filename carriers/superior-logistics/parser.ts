import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Superior Logistics's Courier Navigator host, which its tracking page searches. */
export const SUPERIOR_LOGISTICS: NavigatorTenant = { carrier: 'superior-logistics', name: 'Superior Logistics', host: 'superior.couriernavigator-secure.com' };

export const normalizeSuperiorLogisticsNumber = (raw: string): string => navigatorNumber(SUPERIOR_LOGISTICS, raw);

export const parseSuperiorLogistics = (body: string, raw: string): CarrierResult => parseNavigator(SUPERIOR_LOGISTICS, body, raw);
