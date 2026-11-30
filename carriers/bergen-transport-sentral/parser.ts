import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Bergen Transport Sentral';
export const CARRIER = 'bergen-transport-sentral';
export const BERGEN_TRANSPORT_SENTRAL_BASE = 'https://bergentsno.opter.cloud';

// Its page declares day-first dates.
export const BERGEN_TRANSPORT_SENTRAL: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: BERGEN_TRANSPORT_SENTRAL_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeBergenTransportSentralNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Bergen Transport Sentral's reply for one number from its Opter tracker. */
export const parseBergenTransportSentral = (body: string, number: string): CarrierResult => parseOpterReply(body, number, BERGEN_TRANSPORT_SENTRAL);
