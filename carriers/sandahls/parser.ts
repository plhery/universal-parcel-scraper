import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Sandahls';
export const CARRIER = 'sandahls';
// Its own Opter server, under the host's /opter folder.
export const SANDAHLS_BASE = 'https://portal.sandahlsbolagen.se/opter';

// Its page declares year-first dates, as Opter's own layout.
export const SANDAHLS: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: SANDAHLS_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeSandahlsNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Sandahls's reply for one number from its Opter tracker. */
export const parseSandahls = (body: string, number: string): CarrierResult => parseOpterReply(body, number, SANDAHLS);
