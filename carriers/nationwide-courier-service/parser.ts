import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Nationwide Courier Service's Courier Navigator host, which its tracking page searches. */
export const NATIONWIDE_COURIER_SERVICE: NavigatorTenant = { carrier: 'nationwide-courier-service', name: 'Nationwide Courier Service', host: 'nationwide.couriernavigator-secure.com' };

export const normalizeNationwideCourierServiceNumber = (raw: string): string => navigatorNumber(NATIONWIDE_COURIER_SERVICE, raw);

export const parseNationwideCourierService = (body: string, raw: string): CarrierResult => parseNavigator(NATIONWIDE_COURIER_SERVICE, body, raw);
