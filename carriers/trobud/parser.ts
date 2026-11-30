import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Trobud';
export const CARRIER = 'trobud';
// Its tracker on Opter's cloud, under its own subdomain.
export const TROBUD_BASE = 'https://trobudno.opter.cloud';

// Its page declares day-first dates.
export const TROBUD: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: TROBUD_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeTrobudNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Trobud's reply for one number from its Opter tracker. */
export const parseTrobud = (body: string, number: string): CarrierResult => parseOpterReply(body, number, TROBUD);
