import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// A departure and an arrival name their site, in 【】 as J&T writes them or bare as results show them.
const AT_SITE = /^(package is (?:departing from|arrived to)) \S.*$/;
// The round's sentence names its courier.
const ON_ROUND = /^(the package is out for delivery) by \S.*$/;

/** The key a scan's label or sentence is mapped under: without the site or the courier it names. */
export const jtMyKey = (wording: string): string => normalizeStatusWording(wording).replace(AT_SITE, '$1 …').replace(ON_ROUND, '$1');

const STAGES = new Map<string, Stage>(statuses.entries.map((entry) => [jtMyKey(entry.wording), entry.stage as Stage]));

/** A scan's stage: its label in the map, then its sentence, then the shared wording rules on both, else nothing. */
export function jtMyStage(label: string, sentence: string): ClassifiedWording | null {
  const mapped = STAGES.get(jtMyKey(label)) ?? STAGES.get(jtMyKey(sentence));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  for (const wording of [sentence, label]) {
    const worded = classifyWording(wording, 'in_transit');
    if (worded.source !== 'none') return worded;
  }
  return null;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => STAGES.get(jtMyKey(wording)),
  gaps: [],
};
