import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as ambro } from '../ambro-express/status.js';
import { dhlPolandScanStage } from '../dhl-ecommerce-pl/status.js';
import { statusMap as dpd } from '../dpd-pl/status.js';
import { fedexPlMappedStage } from '../fedex-pl/status.js';
import pointpack from '../pointpack/statuses.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const own = statusWordings(statuses.entries);

/**
 * The words of DHL Parcel's own status codes, which Pointpack lists with their meaning. Its other codes are Poczta
 * Polska's. A wording two codes share with different stages is left out.
 */
const DHL_PARCEL: ReadonlyMap<string, Stage> = (() => {
  const stages = new Map<string, Set<string | undefined>>();
  for (const entry of pointpack.entries) {
    if (entry.code.startsWith('P_')) continue;
    const key = normalizeStatusWording(entry.wording).replace(/\.$/, '');
    stages.set(key, (stages.get(key) ?? new Set()).add(entry.stage));
  }
  return new Map([...stages].flatMap(([wording, [stage, ...others]]) => (stage && !others.length ? [[wording, stage as Stage] as const] : [])));
})();

/**
 * The stage of a courier's own wording, which epaka relays without saying whose it is: epaka's list first, then the
 * maps of the Polish couriers it books. The shared wording rules read no Polish.
 */
function mappedStage(raw: string): Stage | undefined {
  const wording = normalizeStatusWording(raw);
  const bare = wording.replace(/\.$/, '');
  return own.stage(wording) ?? dpd.stage(null, bare) ?? fedexPlMappedStage(null, wording) ?? dhlPolandScanStage(wording)
    ?? DHL_PARCEL.get(bare) ?? ambro.stage(null, bare);
}

/** One scan's stage: a courier's map, else the shared wording rules, else nothing. */
export function epakaStage(wording: string): ClassifiedWording | null {
  const mapped = mappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mappedStage(wording), gaps: [] };
