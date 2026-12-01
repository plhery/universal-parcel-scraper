import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** DX Partners's Courier Navigator host, which its tracking page searches. */
export const DX_PARTNERS: NavigatorTenant = { carrier: 'dx-partners', name: 'DX Partners', host: 'dxpartners.couriernavigator-secure.com' };

export const normalizeDxPartnersNumber = (raw: string): string => navigatorNumber(DX_PARTNERS, raw);

export const parseDxPartners = (body: string, raw: string): CarrierResult => parseNavigator(DX_PARTNERS, body, raw);
