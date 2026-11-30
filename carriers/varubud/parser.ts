import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Varubud';
export const CARRIER = 'varubud';
// Its tracker on Opter's cloud, under its own subdomain.
export const VARUBUD_BASE = 'https://varubudse.opter.cloud';

// Its page declares year-first dates, as Opter's own layout.
export const VARUBUD: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: VARUBUD_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeVarubudNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Varubud's reply for one number from its Opter tracker. */
export const parseVarubud = (body: string, number: string): CarrierResult => parseOpterReply(body, number, VARUBUD);
