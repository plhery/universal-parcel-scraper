import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'MAAM Envíos';
export const CARRIER = 'maam-envios';

export const MAAM_ENVIOS: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'maam.factapp.es', agency: 'MAAM Envíos' };

export const normalizeMaamEnviosNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of MAAM Envíos for one number, from its IRIS tracker. */
export const parseMaamEnvios = (html: string, number: string): CarrierResult => parseIrisPage(html, number, MAAM_ENVIOS);
