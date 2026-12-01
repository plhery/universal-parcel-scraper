import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** One Stop Logistics's Courier Navigator host, which its tracking page searches. */
export const ONE_STOP_LOGISTICS: NavigatorTenant = { carrier: 'one-stop-logistics', name: 'One Stop Logistics', host: 'onestop.couriernavigator-secure.com' };

export const normalizeOneStopLogisticsNumber = (raw: string): string => navigatorNumber(ONE_STOP_LOGISTICS, raw);

export const parseOneStopLogistics = (body: string, raw: string): CarrierResult => parseNavigator(ONE_STOP_LOGISTICS, body, raw);
