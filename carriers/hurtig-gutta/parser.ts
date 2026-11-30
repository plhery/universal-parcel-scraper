import type { CarrierResult } from '../../core/result/index.js';
import { normalizeOpterNumber, parseOpterReply, type OpterTenant } from '../cargobus/opter.js';

export const PROVIDER = 'Hurtig-Gutta';
export const CARRIER = 'hurtig-gutta';
// Its tenant on Opter's cloud.
export const HURTIG_GUTTA_BASE = 'https://hurtigguttano.opter.cloud';

// Its page declares day-first dates.
export const HURTIG_GUTTA: OpterTenant = { carrier: CARRIER, provider: PROVIDER, base: HURTIG_GUTTA_BASE, dateLayout: 'DD.MM.YYYY' };

export const normalizeHurtigGuttaNumber = (raw: string): string => normalizeOpterNumber(raw, PROVIDER);
/** Hurtig-Gutta's reply for one number from its Opter tracker. */
export const parseHurtigGutta = (body: string, number: string): CarrierResult => parseOpterReply(body, number, HURTIG_GUTTA);
