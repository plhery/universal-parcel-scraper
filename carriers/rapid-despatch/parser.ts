import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Rapid Despatch's Courier Navigator host, which its tracking page searches. */
export const RAPID_DESPATCH: NavigatorTenant = { carrier: 'rapid-despatch', name: 'Rapid Despatch', host: 'rapid.couriernavigator-secure.com' };

export const normalizeRapidDespatchNumber = (raw: string): string => navigatorNumber(RAPID_DESPATCH, raw);

export const parseRapidDespatch = (body: string, raw: string): CarrierResult => parseNavigator(RAPID_DESPATCH, body, raw);
