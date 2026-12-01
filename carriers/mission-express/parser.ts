import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Mission Express's Courier Navigator host, which its tracking page searches. */
export const MISSION_EXPRESS: NavigatorTenant = { carrier: 'mission-express', name: 'Mission Express', host: 'missionexp.couriernavigator-secure.com' };

export const normalizeMissionExpressNumber = (raw: string): string => navigatorNumber(MISSION_EXPRESS, raw);

export const parseMissionExpress = (body: string, raw: string): CarrierResult => parseNavigator(MISSION_EXPRESS, body, raw);
