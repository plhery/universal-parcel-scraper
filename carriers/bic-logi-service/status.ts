import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's states, as its rows and its 最新配送状況 line word them. It shows no codes, and the shared wording
// rules read no Japanese, so a wording not listed here has no stage.
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry): entry is typeof entry & { stage: string } => typeof entry.stage === 'string')
  .map((entry) => [entry.wording, entry.stage as Stage]));

/** A wording without spaces or the depot a row adds in brackets: 配達営業所到着(板橋DS). */
export const bicLogiWordingKey = (wording: string): string => wording.normalize('NFKC').replace(/\s+/g, '').replace(/\([^()]*\)$/, '');

/** The stage the tracker's wording gives a state or a row. */
export const bicLogiStage = (wording: string): Stage | undefined => WORDINGS.get(bicLogiWordingKey(wording));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : bicLogiStage(wording)),
  gaps: [],
};
