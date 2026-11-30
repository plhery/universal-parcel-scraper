import type { CarrierResult } from '../../core/result/index.js';
import { normalizeIrisNumber, parseIrisPage, type IrisTenant } from '../mundi-express/iris.js';

export const PROVIDER = 'Logística Alatec';
export const CARRIER = 'logistica-alatec';

export const LOGISTICA_ALATEC: IrisTenant = { carrier: CARRIER, provider: PROVIDER, host: 'logisticaalatec.factapp.es', agency: 'LOGISTICA ALATEC' };

export const normalizeLogisticaAlatecNumber = (raw: string): string => normalizeIrisNumber(raw, PROVIDER);
/** The tracking page of Logística Alatec for one number, from its IRIS tracker. */
export const parseLogisticaAlatec = (html: string, number: string): CarrierResult => parseIrisPage(html, number, LOGISTICA_ALATEC);
