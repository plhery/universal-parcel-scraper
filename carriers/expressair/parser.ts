import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Expressair's Courier Navigator host, which its tracking page searches. */
export const EXPRESSAIR: NavigatorTenant = { carrier: 'expressair', name: 'Expressair', host: 'expressair.couriernavigator-secure.com' };

export const normalizeExpressairNumber = (raw: string): string => navigatorNumber(EXPRESSAIR, raw);

export const parseExpressair = (body: string, raw: string): CarrierResult => parseNavigator(EXPRESSAIR, body, raw);
