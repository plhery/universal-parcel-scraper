import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Velta's Courier Navigator host, which its tracking page searches. */
export const VELTA: NavigatorTenant = { carrier: 'velta', name: 'Velta', host: 'velta.couriernavigator-secure.com' };

export const normalizeVeltaNumber = (raw: string): string => navigatorNumber(VELTA, raw);

export const parseVelta = (body: string, raw: string): CarrierResult => parseNavigator(VELTA, body, raw);
