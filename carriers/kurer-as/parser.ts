import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Kurér';
export const CARRIER = 'kurer-as';
// Its own Opter server, under the host's /opter folder.
export const KURER_BASE = 'https://opter.kurer.no/opter';

// Its page declares year-first dates, as Opter's own layout.
export const KURER: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: KURER_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeKurerNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Kurér's reply for one number from its Opter tracker. */
export const parseKurer = (body: string, number: string): CarrierResult => parseOpterReply(body, number, KURER);
