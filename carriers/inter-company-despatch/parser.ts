import type { CarrierResult } from '../../core/result/index.js';
import { navigatorNumber, parseNavigator, type NavigatorTenant } from '../ubx-uk/courier-navigator.js';

/** Inter Company Despatch's Courier Navigator host, which its tracking page searches. */
export const INTER_COMPANY_DESPATCH: NavigatorTenant = { carrier: 'inter-company-despatch', name: 'Inter Company Despatch', host: 'icd.couriernavigator-secure.com' };

export const normalizeInterCompanyDespatchNumber = (raw: string): string => navigatorNumber(INTER_COMPANY_DESPATCH, raw);

export const parseInterCompanyDespatch = (body: string, raw: string): CarrierResult => parseNavigator(INTER_COMPANY_DESPATCH, body, raw);
