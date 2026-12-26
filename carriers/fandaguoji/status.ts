/**
 * Fardar International's rows carry no code. Its own are English or Chinese phrases naming a
 * station; its partners' relayed rows name a city, facility or note: an entry of
 * `statuses.json` writes the varying part as `…`. A wording no entry reads goes through the
 * shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Each entry's wording as a whole-wording pattern, `…` standing for any text.
const template = (wording: string) => new RegExp(`^${normalizeStatusWording(wording).split('…').map(escape).join('.+?')}$`, 'u');
const TEMPLATES: readonly (readonly [RegExp, Stage])[] = ENTRIES.flatMap((entry) => entry.stage ? [[template(entry.wording), entry.stage as Stage] as const] : []);
const NOTICES: readonly (readonly [RegExp, string])[] = ENTRIES.flatMap((entry) => entry.stage ? [] : [[template(entry.wording), entry.note ?? ''] as const]);

const mapped = (wording: string): Stage | undefined => TEMPLATES.find(([pattern]) => pattern.test(wording))?.[1];
const notice = (wording: string): string | undefined => NOTICES.find(([pattern]) => pattern.test(wording))?.[1];

export const statusMap: CarrierStatusMap = { stage: (code, wording) => (code ? undefined : mapped(normalizeStatusWording(wording))), gaps: [],
  gapNote: (code, wording) => (code ? undefined : notice(normalizeStatusWording(wording))) };

/** A row's stage: the map's, none for a row it leaves out on purpose, else the shared wording rules'. */
export function fandaguojiStage(wording: string): ClassifiedWording | null {
  const key = normalizeStatusWording(wording);
  const stage = mapped(key);
  if (stage) return { stage, source: 'carrier_map' };
  if (notice(key) !== undefined) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
