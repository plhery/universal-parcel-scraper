import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Enset';
export const CARRIER = 'enset';
export const ENSET_BASE = 'https://ensetfi.opter.cloud';

// Its page declares day-first dates without leading zeros.
export const ENSET: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: ENSET_BASE, dateLayout: 'D.M.YYYY' };

export const normalizeEnsetNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Enset's reply for one number from its Opter tracker. */
export const parseEnset = (body: string, number: string): CarrierResult => parseOpterReply(body, number, ENSET);
