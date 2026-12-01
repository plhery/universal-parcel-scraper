import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Onflight Couriers's Courier Navigator host, which its tracking page searches. */
export const ONFLIGHT_COURIERS: NavigatorTenant = { carrier: 'onflight-couriers', name: 'Onflight Couriers', host: 'onflight.couriernavigator-secure.com' };

export const normalizeOnflightCouriersNumber = (raw: string): string => navigatorNumber(ONFLIGHT_COURIERS, raw);

export const parseOnflightCouriers = (body: string, raw: string): CarrierResult => parseNavigator(ONFLIGHT_COURIERS, body, raw);
