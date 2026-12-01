import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Mark 3 International's Courier Navigator host, which its tracking page searches. */
export const MARK_3_INTERNATIONAL: NavigatorTenant = { carrier: 'mark-3-international', name: 'Mark 3 International', host: 'mark3.couriernavigator-secure.com' };

export const normalizeMark3InternationalNumber = (raw: string): string => navigatorNumber(MARK_3_INTERNATIONAL, raw);

export const parseMark3International = (body: string, raw: string): CarrierResult => parseNavigator(MARK_3_INTERNATIONAL, body, raw);
