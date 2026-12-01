import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Axis Global Freight Services's Courier Navigator host, which its tracking page searches. */
export const AXIS_GLOBAL_FREIGHT: NavigatorTenant = { carrier: 'axis-global-freight', name: 'Axis Global Freight Services', host: 'axis-uk.couriernavigator-secure.com' };

export const normalizeAxisGlobalFreightNumber = (raw: string): string => navigatorNumber(AXIS_GLOBAL_FREIGHT, raw);

export const parseAxisGlobalFreight = (body: string, raw: string): CarrierResult => parseNavigator(AXIS_GLOBAL_FREIGHT, body, raw);
