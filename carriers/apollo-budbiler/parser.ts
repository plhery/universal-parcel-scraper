import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Apollo Budbiler';
export const CARRIER = 'apollo-budbiler';
export const APOLLO_BUDBILER_BASE = 'https://apollono.opter.cloud';

// Its page declares day-first dates.
export const APOLLO_BUDBILER: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: APOLLO_BUDBILER_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeApolloBudbilerNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Apollo Budbiler's reply for one number from its Opter tracker. */
export const parseApolloBudbiler = (body: string, number: string): CarrierResult => parseOpterReply(body, number, APOLLO_BUDBILER);
