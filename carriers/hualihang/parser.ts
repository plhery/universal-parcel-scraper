import type { CarrierResult } from '../../core/result/index.js';
import { itdidaNumber, parseItdida, type ItdidaTenant } from '../whwdt/itdida.js';
import { statusMap, hualihangStage } from './status.js';

export const PROVIDER = 'Hualihang';
export const CARRIER = 'hualihang';
export const HUALIHANG_HOST = 'hlh.itdida.com';

/** Hualihang's numbers: it publishes no layout, so the lookup's own range of letters and digits. */
export function normalizeHualihangNumber(raw: string): string {
  return itdidaNumber(raw, PROVIDER);
}

/** Hualihang's (华利航) ITDIDA tenant, `hlh`, read as the platform's reply. */
export const HUALIHANG: ItdidaTenant = {
  carrier: CARRIER, provider: PROVIDER, host: HUALIHANG_HOST, normalize: normalizeHualihangNumber,
  stage: (wording) => hualihangStage(wording), statusMap,
};

/** The reply of the tenant's `queryTracks` lookup. */
export function parseHualihang(payload: unknown, raw: string): CarrierResult {
  return parseItdida(HUALIHANG, payload, raw);
}
