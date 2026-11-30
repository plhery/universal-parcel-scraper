import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'EM Distribusjon';
export const CARRIER = 'em-distribusjon';
export const EM_DISTRIBUSJON_BASE = 'https://emdno.opter.cloud';

// Its page declares day-first dates.
export const EM_DISTRIBUSJON: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: EM_DISTRIBUSJON_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeEmDistribusjonNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** EM Distribusjon's reply for one number from its Opter tracker. */
export const parseEmDistribusjon = (body: string, number: string): CarrierResult => parseOpterReply(body, number, EM_DISTRIBUSJON);
