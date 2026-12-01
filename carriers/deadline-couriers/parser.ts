import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Deadline Couriers's Courier Navigator host, which its tracking page searches. */
export const DEADLINE_COURIERS: NavigatorTenant = { carrier: 'deadline-couriers', name: 'Deadline Couriers', host: 'deadline.couriernavigator-secure.com' };

export const normalizeDeadlineCouriersNumber = (raw: string): string => navigatorNumber(DEADLINE_COURIERS, raw);

export const parseDeadlineCouriers = (body: string, raw: string): CarrierResult => parseNavigator(DEADLINE_COURIERS, body, raw);
