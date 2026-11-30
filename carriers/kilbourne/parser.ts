import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'Kilbourne';
export const CARRIER = 'kilbourne';

export const KILBOURNE: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'kilbourne.factapp.es', agency: 'KILBOURNE CORPORATE S.L.' };

export const normalizeKilbourneNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of Kilbourne for one number, from its IRIS tracker. */
export const parseKilbourne = (html: string, number: string): CarrierResult => parseIrisPage(html, number, KILBOURNE);
