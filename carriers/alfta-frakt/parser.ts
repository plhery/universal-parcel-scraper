import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Alfta Frakt';
export const CARRIER = 'alfta-frakt';
export const ALFTA_FRAKT_BASE = 'https://alftafraktse.opter.cloud';

// Its page declares year-first dates, as Opter's own layout.
export const ALFTA_FRAKT: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: ALFTA_FRAKT_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeAlftaFraktNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Alfta Frakt's reply for one number from its Opter tracker. */
export const parseAlftaFrakt = (body: string, number: string): CarrierResult => parseOpterReply(body, number, ALFTA_FRAKT);
