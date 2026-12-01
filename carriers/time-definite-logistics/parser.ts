import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Time Definite Logistics's Courier Navigator host, which its tracking page searches. */
export const TIME_DEFINITE_LOGISTICS: NavigatorTenant = { carrier: 'time-definite-logistics', name: 'Time Definite Logistics', host: 'timedefinitelog.couriernavigator-secure.com' };

export const normalizeTimeDefiniteLogisticsNumber = (raw: string): string => navigatorNumber(TIME_DEFINITE_LOGISTICS, raw);

export const parseTimeDefiniteLogistics = (body: string, raw: string): CarrierResult => parseNavigator(TIME_DEFINITE_LOGISTICS, body, raw);
