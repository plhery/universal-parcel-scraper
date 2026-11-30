import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Tromsø Budbil Sentral';
export const CARRIER = 'tromso-budbil-sentral';
// Its tenant on Opter's cloud.
export const TROMSO_BUDBIL_BASE = 'https://tbsno.opter.cloud';

// Its page declares day-first dates.
export const TROMSO_BUDBIL: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: TROMSO_BUDBIL_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeTromsoBudbilNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Tromsø Budbil Sentral's reply for one number from its Opter tracker. */
export const parseTromsoBudbil = (body: string, number: string): CarrierResult => parseOpterReply(body, number, TROMSO_BUDBIL);
