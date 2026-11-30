import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'itide';
export const CARRIER = 'itide';
// Its tenant on Opter's cloud.
export const ITIDE_BASE = 'https://itideno.opter.cloud';

// Its page declares day-first dates.
export const ITIDE: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: ITIDE_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeItideNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** itide's reply for one number from its Opter tracker. */
export const parseItide = (body: string, number: string): CarrierResult => parseOpterReply(body, number, ITIDE);
