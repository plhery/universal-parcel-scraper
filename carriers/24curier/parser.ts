import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierManagerNumber, parseCourierManagerPage, type CourierManagerTenant } from './couriermanager.js';

export const PROVIDER = '24Curier';
export const CARRIER = '24curier';
export const TWENTYFOUR_CURIER_PAGE = 'https://app.couriermanager.eu/cscourier/Main';

export const TWENTYFOUR_CURIER: CourierManagerTenant = { carrier: CARRIER, provider: PROVIDER, page: TWENTYFOUR_CURIER_PAGE, appcont: '13' };

export const normalize24CurierNumber = (raw: string): string => normalizeCourierManagerNumber(raw, PROVIDER);
/** 24Curier's tracking page for one AWB, from its CourierManager tracker. */
export const parse24Curier = (html: string, number: string): CarrierResult => parseCourierManagerPage(html, number, TWENTYFOUR_CURIER);
