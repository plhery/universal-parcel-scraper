import type { CarrierResult } from '../../core/result/index.js';
import { itdidaNumber, parseItdida, type ItdidaTenant } from '../whwdt/itdida.js';
import { statusMap, westwegStage } from './status.js';

export const PROVIDER = 'Westweg';
export const CARRIER = 'westweg';
export const WESTWEG_HOST = 'westweg.itdida.com';

/** Westweg's numbers: it publishes no layout, so the lookup's own range of letters and digits. */
export function normalizeWestwegNumber(raw: string): string {
  return itdidaNumber(raw, PROVIDER);
}

/** Westweg GmbH's ITDIDA tenant, `westweg`, read as the platform's reply. */
export const WESTWEG: ItdidaTenant = {
  carrier: CARRIER, provider: PROVIDER, host: WESTWEG_HOST, normalize: normalizeWestwegNumber,
  stage: (wording) => westwegStage(wording), statusMap,
};

/** The reply of the tenant's `queryTracks` lookup. */
export function parseWestweg(payload: unknown, raw: string): CarrierResult {
  return parseItdida(WESTWEG, payload, raw);
}
