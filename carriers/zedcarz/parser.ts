import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Zedcarz's Courier Navigator host, which its tracking page searches. */
export const ZEDCARZ: NavigatorTenant = { carrier: 'zedcarz', name: 'Zedcarz', host: 'zedcarz.couriernavigator-secure.com' };

export const normalizeZedcarzNumber = (raw: string): string => navigatorNumber(ZEDCARZ, raw);

export const parseZedcarz = (body: string, raw: string): CarrierResult => parseNavigator(ZEDCARZ, body, raw);
