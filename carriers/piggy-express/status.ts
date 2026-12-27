import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const stages = new Map(statuses.entries.map(({ wording, stage }) => [normalizeStatusWording(wording), stage as Stage]));

/** What a scan's wording says, as Piggy Express writes it. Other wording is left to the shared rules. */
export const piggyStage = (wording: string): Stage | undefined => stages.get(normalizeStatusWording(wording));

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => piggyStage(wording), gaps: [] };
