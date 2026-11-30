import type { CarrierResult } from '../../core/result/index.js';
import { normalizeCourierManagerNumber, parseCourierManagerPage, type CourierManagerTenant } from '../24curier/couriermanager.js';

export const PROVIDER = 'Sinapseria';
export const CARRIER = 'sinapseria';
export const SINAPSERIA_PAGE = 'https://app.couriermanager.eu/cscourier/Main';

export const SINAPSERIA: CourierManagerTenant = { carrier: CARRIER, provider: PROVIDER, page: SINAPSERIA_PAGE, appcont: '17' };

export const normalizeSinapseriaNumber = (raw: string): string => normalizeCourierManagerNumber(raw, PROVIDER);
/** Sinapseria's tracking page for one AWB, from its CourierManager tracker. */
export const parseSinapseria = (html: string, number: string): CarrierResult => parseCourierManagerPage(html, number, SINAPSERIA);
