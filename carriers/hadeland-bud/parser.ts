import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Hadeland Bud';
export const CARRIER = 'hadeland-bud';
// Its tenant on Opter's cloud.
export const HADELAND_BUD_BASE = 'https://hadelandbudno.opter.cloud';

// Its page declares day-first dates.
export const HADELAND_BUD: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: HADELAND_BUD_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeHadelandBudNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Hadeland Bud's reply for one number from its Opter tracker. */
export const parseHadelandBud = (body: string, number: string): CarrierResult => parseOpterReply(body, number, HADELAND_BUD);
