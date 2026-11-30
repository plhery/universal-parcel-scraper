import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'HSS Transport';
export const CARRIER = 'hss-transport';
// Its tenant on Opter's cloud.
export const HSS_BASE = 'https://hssno.opter.cloud';

// Its page declares day-first dates.
export const HSS: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: HSS_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeHssNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** HSS Transport's reply for one number from its Opter tracker. */
export const parseHss = (body: string, number: string): CarrierResult => parseOpterReply(body, number, HSS);
