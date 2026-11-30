import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'Rojas Express';
export const CARRIER = 'rojas-express';

export const ROJAS_EXPRESS: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'rojasexpress.factapp.es', agency: 'ROJAS EXPRESS S.L' };

export const normalizeRojasExpressNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of Rojas Express for one number, from its IRIS tracker. */
export const parseRojasExpress = (html: string, number: string): CarrierResult => parseIrisPage(html, number, ROJAS_EXPRESS);
