import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Tuffnells' statuses, as its statuses.json records them from the tracking page's script: one
 * vocabulary for the parcel and its scans, each with the name the page gives it.
 */
interface Entry { readonly code: string; readonly wording: string; readonly stage: string }

const ENTRIES = statuses.entries as readonly Entry[];
const STAGES: ReadonlyMap<string, Stage> = new Map(ENTRIES.map(({ code, stage }) => [code, stage as Stage]));
const NAMES: ReadonlyMap<string, string> = new Map(ENTRIES.map(({ code, wording }) => [code, wording]));

/** The reasons the tracking page names for a scan, such as why a delivery failed. */
const REASONS: ReadonlyMap<string, string> = new Map([
  ['no_answer', 'No answer at the door'],
  ['refused', 'Delivery refused'],
  ['address_not_found', 'Address not found'],
  ['access_issue', "Couldn't get access"],
  ['unsafe_to_leave', 'Nowhere safe to leave it'],
  ['business_closed', 'Business was closed'],
  ['other', 'Other reason'],
]);

/** The stage of a status. */
export const tuffnellsStage = (code: string): Stage | undefined => STAGES.get(code);

/** The tracking page's name for a status. */
export const tuffnellsStatusName = (code: string): string | undefined => NAMES.get(code);

/** The tracking page's words for a scan's reason; an unlisted one with its underscores read as spaces, as the page shows it. */
export const tuffnellsReason = (code: string): string => REASONS.get(code) ?? code.replace(/_/g, ' ');

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: [],
};
