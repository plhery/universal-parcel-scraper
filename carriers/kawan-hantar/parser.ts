import type { CarrierResult } from '../../core/result/index.js';
import { type DelyvaTenant, normalizeDelyvaNumber, parseDelyva } from '../babyxpress/delyva.js';

export const PROVIDER = 'kawan-hantar';

/** Kawan Hantar's Delyva tenant, `kawanhantar.delyva.app`, whose tracker page names this company id. */
export const KAWAN_HANTAR: DelyvaTenant = { provider: PROVIDER, name: 'Kawan Hantar', companyId: '6c51f37f-6e10-4675-8eec-db78616b00cd' };

/** A number for Kawan Hantar's tracker. */
export const normalizeKawanHantarNumber = (raw: string): string => normalizeDelyvaNumber(raw, KAWAN_HANTAR);

/** Reads one reply of the Delyva tracking service for a Kawan Hantar consignment. */
export const parseKawanHantar = (payload: unknown, number: string): CarrierResult => parseDelyva(payload, number, KAWAN_HANTAR);
