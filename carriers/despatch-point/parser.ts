import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Despatch Point's Courier Navigator host, which its tracking page searches. */
export const DESPATCH_POINT: NavigatorTenant = { carrier: 'despatch-point', name: 'Despatch Point', host: 'despatchpoint.couriernavigator-secure.com' };

export const normalizeDespatchPointNumber = (raw: string): string => navigatorNumber(DESPATCH_POINT, raw);

export const parseDespatchPoint = (body: string, raw: string): CarrierResult => parseNavigator(DESPATCH_POINT, body, raw);
