import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Logix Couriers's Courier Navigator host, which its tracking page searches. */
export const LOGIX_COURIERS: NavigatorTenant = { carrier: 'logix-couriers', name: 'Logix Couriers', host: 'logix.couriernavigator-secure.com' };

export const normalizeLogixCouriersNumber = (raw: string): string => navigatorNumber(LOGIX_COURIERS, raw);

export const parseLogixCouriers = (body: string, raw: string): CarrierResult => parseNavigator(LOGIX_COURIERS, body, raw);
