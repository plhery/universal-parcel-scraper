import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** LCA International's Courier Navigator host, which its tracking page searches. */
export const LCA_INTERNATIONAL: NavigatorTenant = { carrier: 'lca-international', name: 'LCA International', host: 'lcaint.couriernavigator-secure.com' };

export const normalizeLcaInternationalNumber = (raw: string): string => navigatorNumber(LCA_INTERNATIONAL, raw);

export const parseLcaInternational = (body: string, raw: string): CarrierResult => parseNavigator(LCA_INTERNATIONAL, body, raw);
