import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'PAQLine';
export const CARRIER = 'paqline';

export const PAQLINE: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'navarra.factapp.es', agency: 'PAQLINE' };

export const normalizePaqlineNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of PAQLine for one number, from its IRIS tracker. */
export const parsePaqline = (html: string, number: string): CarrierResult => parseIrisPage(html, number, PAQLINE);
