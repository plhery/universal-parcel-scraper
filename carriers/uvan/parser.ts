import type { CarrierResult } from '../../core/result/index.js';
import { itdidaNumber, parseItdida, type ItdidaTenant } from '../whwdt/itdida.js';
import { statusMap, uvanStage } from './status.js';

export const PROVIDER = 'UVAN';
export const CARRIER = 'uvan';
export const UVAN_HOST = 'uvan.itdida.com';

/** UVAN's numbers: it publishes no layout, so the lookup's own range of letters and digits. */
export function normalizeUvanNumber(raw: string): string {
  return itdidaNumber(raw, PROVIDER);
}

/** UVAN's (宇环国际物流) ITDIDA tenant, `uvan`, read as the platform's reply. */
export const UVAN: ItdidaTenant = {
  carrier: CARRIER, provider: PROVIDER, host: UVAN_HOST, normalize: normalizeUvanNumber,
  stage: (wording) => uvanStage(wording), statusMap,
};

/** The reply of the tenant's `queryTracks` lookup. */
export function parseUvan(payload: unknown, raw: string): CarrierResult {
  return parseItdida(UVAN, payload, raw);
}
