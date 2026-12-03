import type { CarrierResult } from '../../core/result/index.js';
import { type DelyvaTenant, normalizeDelyvaNumber, parseDelyva } from '../babyxpress/delyva.js';

export const PROVIDER = 'agroxpress';

/** AgroXpress's Delyva tenant, `agroxpress.delyva.app`, whose tracker page names this company id. */
export const AGROXPRESS: DelyvaTenant = { provider: PROVIDER, name: 'AgroXpress', companyId: '79b4c205-e574-4bf2-8b42-cd7135f86d83' };

/** A number for AgroXpress's tracker. */
export const normalizeAgroXpressNumber = (raw: string): string => normalizeDelyvaNumber(raw, AGROXPRESS);

/** Reads one reply of the Delyva tracking service for a AgroXpress consignment. */
export const parseAgroXpress = (payload: unknown, number: string): CarrierResult => parseDelyva(payload, number, AGROXPRESS);
