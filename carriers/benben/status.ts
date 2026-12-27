import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { swiftxRelayedStage } from '../swiftx/status.js';
import statuses from './statuses.json' with { type: 'json' };

const ENTRIES: readonly { readonly code?: string; readonly wording: string; readonly stage: string | null }[] = statuses.entries;
const WORDINGS = statusWordings(ENTRIES);

// The line's row naming the delivering carrier's number: "Last Mile Tracking Number: SWX…".
const LAST_MILE = /^(last mile tracking number:) ?[a-z0-9]{6,40}$/;

// The number becomes an ellipsis.
const key = (wording: string): string => wording.replace(LAST_MILE, '$1 …');

/**
 * The stage Benben's map gives a row, by its `normalizeStatusWording` wording: the line's own and
 * those it copies from SwiftX, which SwiftX's map reads where this one does not list them: a failed delivery comes
 * with the driver's note and SwiftX's help line. Other delivering carriers' wordings are left to the shared wording rules.
 */
export function benbenStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording)) ?? (isBenbenNotice(wording) ? undefined : swiftxRelayedStage(wording));
}

/**
 * Whether a row, by its `normalizeStatusWording` wording, is the line's naming of the delivering
 * carrier's number, which the map lists without a stage: a notice, not a movement.
 */
export const isBenbenNotice = (wording: string): boolean => WORDINGS.unstaged(key(wording));

const NOTICE_NOTE = 'The line names the delivering carrier\'s number: the parcel keeps the stage of the scan before it.';

export const statusMap: CarrierStatusMap = { stage: benbenStage, gaps: [],
  gapNote: (_code, wording) => (isBenbenNotice(wording) ? NOTICE_NOTE : undefined) };
