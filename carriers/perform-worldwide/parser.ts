import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Perform Worldwide's Courier Navigator host, which its tracking page searches. */
export const PERFORM_WORLDWIDE: NavigatorTenant = { carrier: 'perform-worldwide', name: 'Perform Worldwide', host: 'perform-wordpress.couriernavigator-secure.com' };

export const normalizePerformWorldwideNumber = (raw: string): string => navigatorNumber(PERFORM_WORLDWIDE, raw);

export const parsePerformWorldwide = (body: string, raw: string): CarrierResult => parseNavigator(PERFORM_WORLDWIDE, body, raw);
