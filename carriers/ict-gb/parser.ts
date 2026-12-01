import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** ICT GB's Courier Navigator host, which its tracking page searches. */
export const ICT_GB: NavigatorTenant = { carrier: 'ict-gb', name: 'ICT GB', host: 'mark3africa.couriernavigator-secure.com' };

export const normalizeIctGbNumber = (raw: string): string => navigatorNumber(ICT_GB, raw);

export const parseIctGb = (body: string, raw: string): CarrierResult => parseNavigator(ICT_GB, body, raw);
