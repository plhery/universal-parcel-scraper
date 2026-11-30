import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'Trablisa Exprés';
export const CARRIER = 'trablisa-expres';

export const TRABLISA_EXPRES: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'trablisa.factapp.es', agency: 'TRABLISA DISTRIBUCION Y SERVICIOS' };

export const normalizeTrablisaExpresNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of Trablisa Exprés for one number, from its IRIS tracker. */
export const parseTrablisaExpres = (html: string, number: string): CarrierResult => parseIrisPage(html, number, TRABLISA_EXPRES);
