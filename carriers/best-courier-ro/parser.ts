import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierManagerNumber, parseCourierManagerPage, type CourierManagerTenant } from '../24curier/couriermanager.js';

export const PROVIDER = 'Best Courier';
export const CARRIER = 'best-courier-ro';
export const BEST_COURIER_RO_PAGE = 'https://app.couriermanager.eu/cscourier/Main';

export const BEST_COURIER_RO: CourierManagerTenant = { carrier: CARRIER, provider: PROVIDER, page: BEST_COURIER_RO_PAGE, appcont: '12' };

export const normalizeBestCourierRoNumber = (raw: string): string => normalizeCourierManagerNumber(raw, PROVIDER);
/** Best Courier's tracking page for one AWB, from its CourierManager tracker. */
export const parseBestCourierRo = (html: string, number: string): CarrierResult => parseCourierManagerPage(html, number, BEST_COURIER_RO);
