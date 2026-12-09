import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * iBuy's own steps, which carry no code. The courier's rows it relays are in English and fall to
 * the shared wording rules.
 */
const STATUSES: ReadonlyMap<string, Stage> = new Map([
  ['待出库', 'accepted'],
  ['快递送货中', 'in_transit'],
]);

/** iBuy closing the waybill weeks after the courier's last row: no movement. */
export const IBUY_CLOSED = '完成';

/** The stage the map gives a status, if it knows it. */
export function ibuyMappedStage(wording: string): Stage | undefined {
  return STATUSES.get(wording.replace(/\s+/g, ' ').trim());
}

/** A status's stage: the map, else the shared wording rules, else nothing. The closing step gets none. */
export function ibuyStage(wording: string): ClassifiedWording | null {
  const mapped = ibuyMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (wording.trim() === IBUY_CLOSED) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one status, by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : ibuyMappedStage(wording)),
  gaps: [{ wording: normalizeStatusWording(IBUY_CLOSED),
    note: 'iBuy closing the waybill, weeks after the courier delivered it: the stage of the scan before it stands.' }],
};
