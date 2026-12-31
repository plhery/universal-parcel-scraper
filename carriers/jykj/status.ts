import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { withoutGofoSupportLine } from '../gofo/support.js';
import { yweRelayedStage } from '../ywe/status.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// GOFO's delivery names where it left the parcel: "Delivered, Door/Yard.".
const DELIVERED_AT = /^delivered, (?!to original sender\b)[^.]{1,60}\.?$/;

/** The wording a row is listed under: GOFO's delivery without its support line, the place it left the parcel an ellipsis. */
const key = (wording: string): string => withoutGofoSupportLine(wording).replace(DELIVERED_AT, 'delivered, ….');

/**
 * The stage JYKJ's map gives a row, by its `normalizeStatusWording` wording, then YWE's for the scans copied from it.
 * A row's kind code decides nothing.
 */
export const jykjStage = (_code: string | null, wording: string): Stage | undefined => WORDINGS.stage(key(wording)) ?? yweRelayedStage(wording);

/** The English the adapter shows for a row worded in Chinese. */
export const jykjEnglish = (_code: string | null, wording: string): string | undefined => WORDINGS.english(key(wording));

export const statusMap: CarrierStatusMap = { stage: jykjStage, gaps: [] };
