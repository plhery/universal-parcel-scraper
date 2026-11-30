import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Blå Kurér';
export const CARRIER = 'bla-kurer';
export const BLA_KURER_BASE = 'https://blakurerno.opter.cloud';

// Its page declares day-first dates.
export const BLA_KURER: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: BLA_KURER_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeBlaKurerNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Blå Kurér's reply for one number from its Opter tracker. */
export const parseBlaKurer = (body: string, number: string): CarrierResult => parseOpterReply(body, number, BLA_KURER);
