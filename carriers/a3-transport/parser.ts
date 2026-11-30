import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'A3 Transport';
export const CARRIER = 'a3-transport';
export const A3_TRANSPORT_BASE = 'https://a3transportno.opter.cloud';

// Its page declares day-first dates.
export const A3_TRANSPORT: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: A3_TRANSPORT_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeA3TransportNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** A3 Transport's reply for one number from its Opter tracker. */
export const parseA3Transport = (body: string, number: string): CarrierResult => parseOpterReply(body, number, A3_TRANSPORT);
