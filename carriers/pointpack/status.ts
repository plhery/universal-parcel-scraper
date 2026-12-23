import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The status codes the tracking page's script knows, with the Polish words it shows for each. Pointpack's own
 * codes sit beside DHL Parcel's and Poczta Polska's (prefixed P_), which carry its parcels. The page drops a scan
 * whose code it does not know, and so does the adapter.
 */
const CODES: ReadonlyMap<string, { wording: string; stage?: Stage }> = new Map(statuses.entries
  .map((entry) => [entry.code, { wording: entry.wording, ...(entry.stage ? { stage: entry.stage as Stage } : {}) }]));

/** The words the page shows for a status code, and its stage, or undefined for a code the page does not know. */
export const pointpackStatus = (code: string): { wording: string; stage?: Stage } | undefined => CODES.get(code);

/**
 * Codes of the way back whose words name another place than the sender, or misspell it. P_NDZK corrects a decision to
 * send the parcel back, and P_ZZPZ only says that nobody collected it: neither is among them.
 */
const WAY_BACK: ReadonlySet<string> = new Set(['P_CZDKN', 'P_NDZ', 'P_NDZ_ZPO', 'P_ZDUN', 'P_ZDUN_ZPO',
  'RETURNED_TO_POINTPACK', 'RETURNING_TO_POINTPACK', 'RETURNING_TO_REMOTE_SENDER']);

/** Whether a status code is one of those. */
export const pointpackGoesBack = (code: string): boolean => WAY_BACK.has(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code)?.stage : undefined),
  // Notices and recipient choices that move nothing: the parcel keeps the stage of the scan before them.
  gaps: statuses.entries.filter((entry) => !entry.stage).map((entry) => ({ code: entry.code, note: entry.note! })),
};
