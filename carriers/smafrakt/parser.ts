import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Småfrakt';
export const CARRIER = 'smafrakt';
// Its tenant on Opter's cloud.
export const SMAFRAKT_BASE = 'https://smafraktse.opter.cloud';

// Its page declares year-first dates, as Opter's own layout.
export const SMAFRAKT: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: SMAFRAKT_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeSmafraktNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Småfrakt's reply for one number from its Opter tracker. */
export const parseSmafrakt = (body: string, number: string): CarrierResult => parseOpterReply(body, number, SMAFRAKT);
