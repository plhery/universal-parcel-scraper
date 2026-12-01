import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Team Air Express's Courier Navigator host, which its tracking page searches. */
export const TEAM_AIR_EXPRESS: NavigatorTenant = { carrier: 'team-air-express', name: 'Team Air Express', host: 'teamair.couriernavigator-secure.com' };

export const normalizeTeamAirExpressNumber = (raw: string): string => navigatorNumber(TEAM_AIR_EXPRESS, raw);

export const parseTeamAirExpress = (body: string, raw: string): CarrierResult => parseNavigator(TEAM_AIR_EXPRESS, body, raw);
