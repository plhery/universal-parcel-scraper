import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Jet Express';
export const CARRIER = 'jet-express-ee';
// Its own Opter server, under the host's /opter folder.
export const JET_EXPRESS_BASE = 'https://portal.kuller.ee/opter';

// Its page declares year-first dates, as Opter's own layout.
export const JET_EXPRESS: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: JET_EXPRESS_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeJetExpressNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Jet Express's reply for one number from its Opter tracker. */
export const parseJetExpress = (body: string, number: string): CarrierResult => parseOpterReply(body, number, JET_EXPRESS);
