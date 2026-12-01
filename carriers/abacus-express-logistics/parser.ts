import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Abacus Express Logistics's Courier Navigator host, which its tracking page searches. */
export const ABACUS_EXPRESS_LOGISTICS: NavigatorTenant = { carrier: 'abacus-express-logistics', name: 'Abacus Express Logistics', host: 'abacus.couriernavigator-secure.com' };

export const normalizeAbacusExpressLogisticsNumber = (raw: string): string => navigatorNumber(ABACUS_EXPRESS_LOGISTICS, raw);

export const parseAbacusExpressLogistics = (body: string, raw: string): CarrierResult => parseNavigator(ABACUS_EXPRESS_LOGISTICS, body, raw);
