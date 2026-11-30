import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Sped Trans';
export const CARRIER = 'sped-trans';
// Its Opter server on amp.andmork.com, under the host's /opter folder.
export const SPED_TRANS_BASE = 'https://amp.andmork.com/opter';

// Its page declares day-first dates.
export const SPED_TRANS: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: SPED_TRANS_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeSpedTransNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Sped Trans's reply for one number from its Opter tracker. */
export const parseSpedTrans = (body: string, number: string): CarrierResult => parseOpterReply(body, number, SPED_TRANS);
