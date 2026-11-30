import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'A2B';
export const CARRIER = 'a2b-fi';
export const A2B_FI_BASE = 'https://a2bfi.opter.cloud';

// Its page declares day-first dates without leading zeros.
export const A2B_FI: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: A2B_FI_BASE, dateLayout: 'D.M.YYYY' };

export const normalizeA2bFiNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** A2B's reply for one number from its Opter tracker. */
export const parseA2bFi = (body: string, number: string): CarrierResult => parseOpterReply(body, number, A2B_FI);
