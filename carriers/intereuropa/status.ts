import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The page can write a status in two languages, the first cut at its start: "TAVLJENO#EN#DELIVERED", of "DOSTAVLJENO".
const ENGLISH_PART = /#EN#([^#]+)$/i;

/** A status as the map lists it: the English of one written in two languages, any other as it is. */
export const intereuropaWording = (wording: string): string => ENGLISH_PART.exec(wording)?.[1]?.trim() || wording;

/** The stage Intereuropa's map gives a status, by its `normalizeStatusWording` wording, in Croatian, Slovenian or English. */
export const intereuropaStage = (wording: string): Stage | undefined => WORDINGS.stage(wording);

/** The English the adapter shows for a status its pages word in Croatian or Slovenian. */
export const intereuropaEnglish = (wording: string): string | undefined => WORDINGS.english(wording);

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => intereuropaStage(intereuropaWording(wording)), gaps: [] };
