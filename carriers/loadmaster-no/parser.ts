import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'LoadMaster';
export const CARRIER = 'loadmaster-no';
// Its tenant on Opter's cloud.
export const LOADMASTER_BASE = 'https://loadmasterno.opter.cloud';

// Its page declares day-first dates.
export const LOADMASTER: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: LOADMASTER_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeLoadMasterNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** LoadMaster's reply for one number from its Opter tracker. */
export const parseLoadMaster = (body: string, number: string): CarrierResult => parseOpterReply(body, number, LOADMASTER);
