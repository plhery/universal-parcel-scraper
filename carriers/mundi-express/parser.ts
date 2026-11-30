import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from './iris.js';

export const PROVIDER = 'Mundi Express';
export const CARRIER = 'mundi-express';

export const MUNDI_EXPRESS: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'zaragoza.factapp.es', agency: 'Mundi Express Aragón' };

export const normalizeMundiExpressNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** Mundi Express's tracking page for one number, from its IRIS tracker. */
export const parseMundiExpress = (html: string, number: string): CarrierResult => parseIrisPage(html, number, MUNDI_EXPRESS);
