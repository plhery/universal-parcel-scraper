import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/**
 * The stage of one of EKING's status keys. The tracking page writes any other key starting with `customs` as a customs
 * update, so those read as customs too.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) ?? (/^customs/.test(code) ? 'customs' : undefined) : undefined),
  gaps: [],
};
