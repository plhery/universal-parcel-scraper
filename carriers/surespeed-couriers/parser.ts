import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Surespeed Couriers's Courier Navigator host, which its tracking page searches. */
export const SURESPEED_COURIERS: NavigatorTenant = { carrier: 'surespeed-couriers', name: 'Surespeed Couriers', host: 'surespeed.couriernavigator-secure.com' };

export const normalizeSurespeedCouriersNumber = (raw: string): string => navigatorNumber(SURESPEED_COURIERS, raw);

export const parseSurespeedCouriers = (body: string, raw: string): CarrierResult => parseNavigator(SURESPEED_COURIERS, body, raw);
