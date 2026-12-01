import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Associated Air Services's Courier Navigator host, which its tracking page searches. */
export const ASSOCIATED_AIR_SERVICES: NavigatorTenant = { carrier: 'associated-air-services', name: 'Associated Air Services', host: 'associated.couriernavigator-secure.com' };

export const normalizeAssociatedAirServicesNumber = (raw: string): string => navigatorNumber(ASSOCIATED_AIR_SERVICES, raw);

export const parseAssociatedAirServices = (body: string, raw: string): CarrierResult => parseNavigator(ASSOCIATED_AIR_SERVICES, body, raw);
