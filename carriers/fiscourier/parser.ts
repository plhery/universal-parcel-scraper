import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'Fiscourier';
export const CARRIER = 'fiscourier';

export const FISCOURIER: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'fiscourier.factapp.es', agency: 'FISCOURIER' };

export const normalizeFiscourierNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of Fiscourier for one number, from its IRIS tracker. */
export const parseFiscourier = (html: string, number: string): CarrierResult => parseIrisPage(html, number, FISCOURIER);
