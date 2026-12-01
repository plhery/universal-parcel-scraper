import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Miracle International's Courier Navigator host, which its tracking page searches. */
export const MIRACLE_INTERNATIONAL: NavigatorTenant = { carrier: 'miracle-international', name: 'Miracle International', host: 'miracle.couriernavigator-secure.com' };

export const normalizeMiracleInternationalNumber = (raw: string): string => navigatorNumber(MIRACLE_INTERNATIONAL, raw);

export const parseMiracleInternational = (body: string, raw: string): CarrierResult => parseNavigator(MIRACLE_INTERNATIONAL, body, raw);
