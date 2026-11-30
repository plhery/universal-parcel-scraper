import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'Altcamp Express';
export const CARRIER = 'altcamp-express';

export const ALTCAMP_EXPRESS: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'valls.factapp.es', agency: 'Alt Camp Express' };

export const normalizeAltcampExpressNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of Altcamp Express for one number, from its IRIS tracker. */
export const parseAltcampExpress = (html: string, number: string): CarrierResult => parseIrisPage(html, number, ALTCAMP_EXPRESS);
