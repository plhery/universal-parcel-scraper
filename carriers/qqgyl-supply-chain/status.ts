import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);
// The line's sorting centre names its city, "Parcel departure in Example City Sorting Centre.": the map has an ellipsis for it.
const wordingKey = (wording: string): string => wording.replace(/^(parcel departure in ).+( sorting centre\.?)$/, '$1…$2');

/** QQGYL Supply Chain's own map: the rows seen. The shared wording rules stage the other scans they read. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDINGS.stage(wordingKey(wording)), gaps: [] };

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function qqgylSupplyChainStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.stage(wordingKey(normalizeStatusWording(wording)));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
