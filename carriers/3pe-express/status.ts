import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const listed = statuses.entries.flatMap(({ wording, ...entry }) => (wording ? [{ ...entry, wording }] : []));
const WORDINGS = statusWordings(listed);
const CODES = new Map(statuses.entries.flatMap((entry) => (entry.wording ? [] : [[entry.code, entry.stage as Stage] as const])));
// Why each wording listed without a stage has none.
const NOTES = new Map(listed.filter((entry) => entry.stage === null).map((entry) => [normalizeStatusWording(entry.wording), entry.note] as const));

/**
 * A scan's stage: by its wording when the map lists it, then by the shared wording rules, then by the ERP's code. The code
 * comes last because it groups: a partner's round comes under the code of a movement (`IT`). Null for a notice, or a scan
 * none of them reads.
 */
export function threePeStage(code: string, description: string): ClassifiedWording | null {
  const wording = normalizeStatusWording(description);
  const mapped = WORDINGS.stage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (WORDINGS.unstaged(wording)) return null;
  const worded = classifyWording(description, 'in_transit');
  if (worded.source !== 'none') return worded;
  const coded = CODES.get(code);
  return coded ? { stage: coded, source: 'carrier_map' } : null;
}

/** The English the map gives for a scan in Chinese: UPS's own words for a scan copied from UPS, a translation for an agent's remark. */
export const threePeEnglish = (description: string): string | undefined => WORDINGS.english(normalizeStatusWording(description));

const CHINESE = /\p{Script=Han}/u;
const COUNTRY_AHEAD = /^(?!CN$)[A-Z]{2}$/;
// An agent writes sentences; UPS's scans in Chinese are bare phrases.
const SENTENCE = /[，。]/u;

/**
 * Whether a scan is an agent's remark in Chinese at the country the parcel goes to, "US". Its staff in China typed it on
 * their own clock, not on the place's.
 */
export function threePeRemark(description: string, location: string): boolean {
  return CHINESE.test(description) && COUNTRY_AHEAD.test(location) && (SENTENCE.test(description) || !threePeEnglish(description));
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const staged = threePeStage(code ?? '', wording);
    return staged?.source === 'carrier_map' ? staged.stage : undefined;
  },
  gaps: [],
  gapNote: (_code, wording) => NOTES.get(wording),
};
