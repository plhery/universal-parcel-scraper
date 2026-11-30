import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierManagerNumber, parseCourierManagerPage, type CourierManagerTenant } from '../24curier/couriermanager.js';

export const PROVIDER = 'FAN Courier Moldova';
export const CARRIER = 'fan-courier-md';
export const FAN_COURIER_MD_PAGE = 'https://app.fancourier.md/fan/Main';

export const FAN_COURIER_MD: CourierManagerTenant = { carrier: CARRIER, provider: PROVIDER, page: FAN_COURIER_MD_PAGE, appcont: '3895' };

export const normalizeFanCourierMdNumber = (raw: string): string => normalizeCourierManagerNumber(raw, PROVIDER);
/** FAN Courier Moldova's tracking page for one AWB, from its CourierManager tracker. */
export const parseFanCourierMd = (html: string, number: string): CarrierResult => parseCourierManagerPage(html, number, FAN_COURIER_MD);
