import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'SITRA';
export const CARRIER = 'sitra-es';

export const SITRA: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'alcorcon.factapp.es', agency: 'SITRA S.L. ALCORCON' };

export const normalizeSitraNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of SITRA for one number, from its IRIS tracker. */
export const parseSitra = (html: string, number: string): CarrierResult => parseIrisPage(html, number, SITRA);
