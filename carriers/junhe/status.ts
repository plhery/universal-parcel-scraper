import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The booked flight's month and day, "Expected flight date is 1-8.", which the map reads as an ellipsis.
const EXPECTED_FLIGHT = /^(expected flight date is )\d{1,2}-\d{1,2}\.?$/;
const key = (wording: string): string => wording.replace(EXPECTED_FLIGHT, '$1…');

/** The stage Junhe's map gives a row, by its `normalizeStatusWording` wording. A row's kind code decides nothing. */
export function junheStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.stage(key(wording));
}

/** The English the adapter shows for a row the tracker words only in Chinese. */
export function junheEnglish(_code: string | null, wording: string): string | undefined {
  return WORDINGS.english(wording);
}

/** Whether a row is the booked flight's day: a notice, no movement. */
export function isJunheNotice(_code: string | null, wording: string): boolean {
  return WORDINGS.unstaged(key(wording));
}

const FORECAST_NOTE = 'The day of the booked flight: a forecast, no movement, so the parcel keeps the stage of the scan before it.';

export const statusMap: CarrierStatusMap = { stage: junheStage, gaps: [],
  gapNote: (code, wording) => (isJunheNotice(code, wording) ? FORECAST_NOTE : undefined) };
