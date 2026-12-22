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

/** The English 3PE's other parcels show for a scan its last mile's system copied from UPS in Chinese. */
export const threePeEnglish = (description: string): string | undefined => WORDINGS.english(normalizeStatusWording(description));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const staged = threePeStage(code ?? '', wording);
    return staged?.source === 'carrier_map' ? staged.stage : undefined;
  },
  gaps: [],
  gapNote: (_code, wording) => NOTES.get(wording),
};
