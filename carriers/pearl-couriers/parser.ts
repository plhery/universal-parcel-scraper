import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Pearl Couriers's Courier Navigator host, which its tracking page searches. */
export const PEARL_COURIERS: NavigatorTenant = { carrier: 'pearl-couriers', name: 'Pearl Couriers', host: 'pearl.couriernavigator-secure.com' };

export const normalizePearlCouriersNumber = (raw: string): string => navigatorNumber(PEARL_COURIERS, raw);

export const parsePearlCouriers = (body: string, raw: string): CarrierResult => parseNavigator(PEARL_COURIERS, body, raw);
