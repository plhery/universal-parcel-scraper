import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Meyership';
export const CARRIER = 'meyership';
// Its own Opter server, under the host's /ms/opter folder.
export const MEYERSHIP_BASE = 'https://kundeportal.meyership.no/ms/opter';

// Its page declares day-first dates.
export const MEYERSHIP: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: MEYERSHIP_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeMeyershipNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Meyership's reply for one number from its Opter tracker. */
export const parseMeyership = (body: string, number: string): CarrierResult => parseOpterReply(body, number, MEYERSHIP);
