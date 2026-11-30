import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Eek Logistikk';
export const CARRIER = 'eek-logistikk';
// Its Opter server on driftcentral.net, under the host's /opter folder.
export const EEK_LOGISTIKK_BASE = 'https://eek.driftcentral.net/opter';

// Its page declares day-first dates.
export const EEK_LOGISTIKK: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: EEK_LOGISTIKK_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeEekLogistikkNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Eek Logistikk's reply for one number from its Opter tracker. */
export const parseEekLogistikk = (body: string, number: string): CarrierResult => parseOpterReply(body, number, EEK_LOGISTIKK);
