import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** ICR Worldwide's Courier Navigator host, which its tracking page searches. */
export const ICR_WORLDWIDE: NavigatorTenant = { carrier: 'icr-worldwide', name: 'ICR Worldwide', host: 'icronline.couriernavigator-secure.com' };

export const normalizeIcrWorldwideNumber = (raw: string): string => navigatorNumber(ICR_WORLDWIDE, raw);

export const parseIcrWorldwide = (body: string, raw: string): CarrierResult => parseNavigator(ICR_WORLDWIDE, body, raw);
