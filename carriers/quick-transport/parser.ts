import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Quick Transport';
export const CARRIER = 'quick-transport';
// Its tenant on Opter's cloud.
export const QUICK_TRANSPORT_BASE = 'https://quickno.opter.cloud';

// Its page declares day-first dates.
export const QUICK_TRANSPORT: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: QUICK_TRANSPORT_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeQuickTransportNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Quick Transport's reply for one number from its Opter tracker. */
export const parseQuickTransport = (body: string, number: string): CarrierResult => parseOpterReply(body, number, QUICK_TRANSPORT);
