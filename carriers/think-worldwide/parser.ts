import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Think Worldwide's Courier Navigator host, which its tracking page searches. */
export const THINK_WORLDWIDE: NavigatorTenant = { carrier: 'think-worldwide', name: 'Think Worldwide', host: 'think.couriernavigator-secure.com' };

export const normalizeThinkWorldwideNumber = (raw: string): string => navigatorNumber(THINK_WORLDWIDE, raw);

export const parseThinkWorldwide = (body: string, raw: string): CarrierResult => parseNavigator(THINK_WORLDWIDE, body, raw);
