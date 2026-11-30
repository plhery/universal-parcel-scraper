import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Svenns Transport';
export const CARRIER = 'svenns-transport';
// Its tenant on Opter's cloud.
export const SVENNS_BASE = 'https://svennsno.opter.cloud';

// Its page declares day-first dates.
export const SVENNS: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: SVENNS_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeSvennsNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Svenns Transport's reply for one number from its Opter tracker. */
export const parseSvenns = (body: string, number: string): CarrierResult => parseOpterReply(body, number, SVENNS);
