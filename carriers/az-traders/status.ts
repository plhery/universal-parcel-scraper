/**
 * AZ Traders' statuses: the wordings its staff pick in the order tracking plugin, one per row, without a code.
 * A wording the map does not know takes the shared wording rules.
 */
import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDED: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => (wording ? WORDED.get(normalizeStatusWording(wording)) : undefined),
  gaps: [],
};
