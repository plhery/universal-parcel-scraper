import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Any other step, as a row copied from the delivering carrier: its words alone say what happened.
const OTHER = 'ETC';

// Each scan carries an event code beside its English wording.
const CODED = statuses.entries.filter(entry => entry.code !== OTHER);
const CODES: ReadonlyMap<string, Stage> = new Map(CODED.map(entry => [entry.code, entry.stage as Stage] as const));
const COPIED: ReadonlyMap<string, Stage> = new Map(statuses.entries.filter(entry => entry.code === OTHER)
  .map(entry => [normalizeStatusWording(entry.wording), entry.stage as Stage] as const));

// The tracker's own words for a code: its first entry.
const WORDINGS: ReadonlyMap<string, string> = new Map([...CODED].reverse().map(entry => [entry.code, entry.wording] as const));

/** The words the tracker's history has for a scan's code, which its search gives without them. */
export const pantosWording = (code: string): string | undefined => WORDINGS.get(code);

const mappedStage = (code: string, wording: string): Stage | undefined =>
  (code === OTHER ? COPIED.get(normalizeStatusWording(wording)) : CODES.get(code));

/** A scan's stage by its code, or a copied row's by its wording, else by the shared rules for its wording. */
export function pantosStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = mappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const shared = classifyWording(wording, 'in_transit');
  return shared.source === 'none' ? null : shared;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? mappedStage(code, wording) : undefined),
  gaps: [],
};
