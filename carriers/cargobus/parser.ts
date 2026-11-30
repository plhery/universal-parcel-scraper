import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from './opter.js';

export const PROVIDER = 'Cargobus';
export const CARRIER = 'cargobus';
export const CARGOBUS_BASE = 'https://cargobusee.opter.cloud';

// Its page declares day-first dates.
export const CARGOBUS: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: CARGOBUS_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeCargobusNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Cargobus's reply for one number from its Opter tracker. */
export const parseCargobus = (body: string, number: string): CarrierResult => parseOpterReply(body, number, CARGOBUS);
