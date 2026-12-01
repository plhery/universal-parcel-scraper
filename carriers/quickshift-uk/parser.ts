import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Quickshift UK's Courier Navigator host, which its tracking page searches. */
export const QUICKSHIFT_UK: NavigatorTenant = { carrier: 'quickshift-uk', name: 'Quickshift UK', host: 'quickshift.couriernavigator-secure.com' };

export const normalizeQuickshiftUkNumber = (raw: string): string => navigatorNumber(QUICKSHIFT_UK, raw);

export const parseQuickshiftUk = (body: string, raw: string): CarrierResult => parseNavigator(QUICKSHIFT_UK, body, raw);
