import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import evidence from './statuses.json' with { type: 'json' };

const WORDINGS = new Map(evidence.entries.map(entry => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The tracker can follow a scan's wording with a unit's code in capitals where other scans name their terminal:
// "Encomenda enviada, ABCDE". The wording decides; the code is no place to read.
const UNIT_CODE = /\s*,\s*[a-z]{3,6}$/;

/** The stage the map gives a `normalizeStatusWording` wording, with or without a unit's code after it. */
const mappedStage = (wording: string): Stage | undefined => WORDINGS.get(wording) ?? WORDINGS.get(wording.replace(UNIT_CODE, ''));

export function azulCargoStage(wording: string): ClassifiedWording | null {
  const stage = mappedStage(normalizeStatusWording(wording));
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mappedStage(wording), gaps: [] };
