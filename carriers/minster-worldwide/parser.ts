import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Minster Worldwide's Courier Navigator host, which its tracking page searches. */
export const MINSTER_WORLDWIDE: NavigatorTenant = { carrier: 'minster-worldwide', name: 'Minster Worldwide', host: 'minster.couriernavigator-secure.com' };

export const normalizeMinsterWorldwideNumber = (raw: string): string => navigatorNumber(MINSTER_WORLDWIDE, raw);

export const parseMinsterWorldwide = (body: string, raw: string): CarrierResult => parseNavigator(MINSTER_WORLDWIDE, body, raw);
