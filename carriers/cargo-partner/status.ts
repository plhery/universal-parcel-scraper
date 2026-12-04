import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The shipment status codes and milestone types, as statuses.json records them. */
export const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code !== undefined && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
export const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code === undefined && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(normalizeStatusWording(wording))),
  gaps: [
    { code: 'CLOSED', note: 'The forwarder closed its file: it says nothing of where the cargo is, so the milestones set the stage.' },
    { code: 'CANCELED_DUE_TO_MERGING', note: 'The shipment was merged into another, which goes on under its own SPOT ID: no stage of its own.' },
  ],
};
