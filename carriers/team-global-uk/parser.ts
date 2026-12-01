import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Team Global's Courier Navigator host, which its tracking page searches. */
export const TEAM_GLOBAL_UK: NavigatorTenant = { carrier: 'team-global-uk', name: 'Team Global', host: 'teamglobal.couriernavigator-secure.com' };

export const normalizeTeamGlobalUkNumber = (raw: string): string => navigatorNumber(TEAM_GLOBAL_UK, raw);

export const parseTeamGlobalUk = (body: string, raw: string): CarrierResult => parseNavigator(TEAM_GLOBAL_UK, body, raw);
