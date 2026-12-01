import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Impact Express's Courier Navigator host, which its tracking page searches. */
export const IMPACT_EXPRESS_UK: NavigatorTenant = { carrier: 'impact-express-uk', name: 'Impact Express', host: 'impact-wp.couriernavigator-secure.com' };

export const normalizeImpactExpressUkNumber = (raw: string): string => navigatorNumber(IMPACT_EXPRESS_UK, raw);

export const parseImpactExpressUk = (body: string, raw: string): CarrierResult => parseNavigator(IMPACT_EXPRESS_UK, body, raw);
