/**
 * JiaYou's rows carry no code: its own rows are fixed sentences, and it copies UniUni's, Neighbour Express's and Canada
 * Post's rows in their own words. An entry of `statuses.json` writes the varying part, a number or a date, as `…`. An
 * entry without a stage is a notice that moves nothing: a booked flight or sailing, the delivery partner's notice that
 * it expects the parcel. A wording no entry reads goes through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Each entry's wording as a whole-wording pattern, `…` standing for any text.
const pattern = (wording: string) => new RegExp(`^${normalizeStatusWording(wording).split('…').map(escape).join('.+?')}$`, 'u');
const TEMPLATES: readonly (readonly [RegExp, Stage])[] = ENTRIES.flatMap((entry) => entry.stage
  ? [[pattern(entry.wording), entry.stage as Stage] as const] : []);
// A notice without a varying part is listed whole; one with a date or a number is matched as a pattern.
const GAPS = ENTRIES.flatMap((entry) => !entry.stage && !entry.wording.includes('…')
  ? [{ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }] : []);
const TEMPLATE_GAPS: readonly (readonly [RegExp, string])[] = ENTRIES.flatMap((entry) => !entry.stage && entry.wording.includes('…')
  ? [[pattern(entry.wording), entry.note ?? ''] as const] : []);

const mapped = (wording: string): Stage | undefined => TEMPLATES.find(([template]) => template.test(wording))?.[1];
const gapNote = (_code: string | null, wording: string): string | undefined => TEMPLATE_GAPS.find(([template]) => template.test(wording))?.[1];

export const statusMap: CarrierStatusMap = {
  wholeWording: true,
  // A code beside a row is a provider's own (17TRACK's `InTransit_Other`): JiaYou's sentence says the step.
  stage: (_code, wording) => mapped(wording),
  gaps: GAPS,
  gapNote,
};

/** Whether the map leaves the row out on purpose: a notice that moves nothing. */
export function isJiayouNotice(wording: string): boolean {
  const key = normalizeStatusWording(wording);
  return !mapped(key) && (GAPS.some((gap) => gap.wording === key) || gapNote(null, key) !== undefined);
}

/** A row's stage: the map's, none for a notice it leaves out on purpose, else the shared wording rules'. */
export function jiayouStage(wording: string): ClassifiedWording | null {
  const stage = mapped(normalizeStatusWording(wording));
  if (stage) return { stage, source: 'carrier_map' };
  if (isJiayouNotice(wording)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
