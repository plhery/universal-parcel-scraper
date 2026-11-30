import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierManagerNumber, parseCourierManagerPage, type CourierManagerTenant } from '../24curier/couriermanager.js';

export const PROVIDER = 'Intelligent Logistik';
export const CARRIER = 'intelligent-logistik';
export const INTELLIGENT_LOGISTIK_PAGE = 'https://app.couriermanager.eu/cscourier/Main';

export const INTELLIGENT_LOGISTIK: CourierManagerTenant = { carrier: CARRIER, provider: PROVIDER, page: INTELLIGENT_LOGISTIK_PAGE, appcont: '1311' };

export const normalizeIntelligentLogistikNumber = (raw: string): string => normalizeCourierManagerNumber(raw, PROVIDER);
/** Intelligent Logistik's tracking page for one AWB, from its CourierManager tracker. */
export const parseIntelligentLogistik = (html: string, number: string): CarrierResult => parseCourierManagerPage(html, number, INTELLIGENT_LOGISTIK);
