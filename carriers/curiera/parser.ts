import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierManagerNumber, parseCourierManagerPage, type CourierManagerTenant } from '../24curier/couriermanager.js';

export const PROVIDER = 'Curiera';
export const CARRIER = 'curiera';
export const CURIERA_PAGE = 'https://app.curiera.ro/cscourier/Main';

export const CURIERA: CourierManagerTenant = { carrier: CARRIER, provider: PROVIDER, page: CURIERA_PAGE, appcont: '4416' };

export const normalizeCurieraNumber = (raw: string): string => normalizeCourierManagerNumber(raw, PROVIDER);
/** Curiera's tracking page for one AWB, from its CourierManager tracker. */
export const parseCuriera = (html: string, number: string): CarrierResult => parseCourierManagerPage(html, number, CURIERA);
