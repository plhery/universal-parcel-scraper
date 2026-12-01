import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** CE Couriers's Courier Navigator host, which its tracking page searches. */
export const CE_COURIERS: NavigatorTenant = { carrier: 'ce-couriers', name: 'CE Couriers', host: 'cecouriers.couriernavigator-secure.com' };

export const normalizeCeCouriersNumber = (raw: string): string => navigatorNumber(CE_COURIERS, raw);

export const parseCeCouriers = (body: string, raw: string): CarrierResult => parseNavigator(CE_COURIERS, body, raw);
