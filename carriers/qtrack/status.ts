import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const entries = statuses.entries as readonly { code: string; wording: string; stage: string }[];

/** A status code as QTrack spells it, with or without spaces: "In Transit" and "InTransit" alike. */
const key = (code: string): string => code.replace(/\s+/g, '').toLowerCase();

const STAGES: ReadonlyMap<string, Stage> = new Map(entries.map((entry) => [key(entry.code), entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage of a shipment's or an event's status code; a code QTrack has not shown has none. */
export function qtrackStage(code: string): Stage | undefined {
  return STAGES.get(key(code));
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? qtrackStage(code) : undefined) ?? WORDINGS.get(wording),
  gaps: [],
};
