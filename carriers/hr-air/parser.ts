import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** HR Air's Courier Navigator host, which its tracking page searches. */
export const HR_AIR: NavigatorTenant = { carrier: 'hr-air', name: 'HR Air', host: 'hrair.couriernavigator-secure.com' };

export const normalizeHrAirNumber = (raw: string): string => navigatorNumber(HR_AIR, raw);

export const parseHrAir = (body: string, raw: string): CarrierResult => parseNavigator(HR_AIR, body, raw);
