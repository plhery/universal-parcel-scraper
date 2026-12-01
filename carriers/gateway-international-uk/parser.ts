import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Gateway International's Courier Navigator host, which its tracking page searches. */
export const GATEWAY_INTERNATIONAL_UK: NavigatorTenant = { carrier: 'gateway-international-uk', name: 'Gateway International', host: 'gatewayint.couriernavigator-secure.com' };

export const normalizeGatewayInternationalUkNumber = (raw: string): string => navigatorNumber(GATEWAY_INTERNATIONAL_UK, raw);

export const parseGatewayInternationalUk = (body: string, raw: string): CarrierResult => parseNavigator(GATEWAY_INTERNATIONAL_UK, body, raw);
