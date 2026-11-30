import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Lillebil';
export const CARRIER = 'lillebil';
// Its own Opter server, under the host's /opter folder.
export const LILLEBIL_BASE = 'https://kundportal.lillebil.se/opter';

// Its page declares year-first dates, as Opter's own layout.
export const LILLEBIL: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: LILLEBIL_BASE, dateLayout: 'YYYY-MM-DD' };

export const normalizeLillebilNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Lillebil's reply for one number from its Opter tracker. */
export const parseLillebil = (body: string, number: string): CarrierResult => parseOpterReply(body, number, LILLEBIL);
