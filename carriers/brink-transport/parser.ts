import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Brink Transport';
export const CARRIER = 'brink-transport';
export const BRINK_TRANSPORT_BASE = 'https://brinkdk.opter.cloud';

// Its page declares day-first dates.
export const BRINK_TRANSPORT: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: BRINK_TRANSPORT_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeBrinkTransportNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Brink Transport's reply for one number from its Opter tracker. */
export const parseBrinkTransport = (body: string, number: string): CarrierResult => parseOpterReply(body, number, BRINK_TRANSPORT);
