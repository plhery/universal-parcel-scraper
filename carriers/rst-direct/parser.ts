import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** RST Direct's Courier Navigator host, which its tracking page searches. */
export const RST_DIRECT: NavigatorTenant = { carrier: 'rst-direct', name: 'RST Direct', host: 'rstdirect.couriernavigator-secure.com' };

export const normalizeRstDirectNumber = (raw: string): string => navigatorNumber(RST_DIRECT, raw);

export const parseRstDirect = (body: string, raw: string): CarrierResult => parseNavigator(RST_DIRECT, body, raw);
