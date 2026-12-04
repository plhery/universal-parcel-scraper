import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** G.L.E.'s status codes and its own wordings, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code !== undefined && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: readonly (readonly [string, Stage])[] = statuses.entries
  .filter((entry) => entry.code === undefined && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage] as const);

/** A wording of G.L.E.'s own, alone or at the start of a scan's detail, or after its state and a dash. */
function ownWording(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  if (!normalized) return undefined;
  return WORDINGS.find(([own]) => normalized === own || normalized.startsWith(`${own} `) || normalized.includes(` - ${own}`))?.[1];
}

/**
 * A scan's stage: G.L.E.'s own detail wording first, as an arrival at a platform comes under the code of a
 * created shipment, then the code, then the shared rules on the state, else nothing.
 */
export function gleStage(code: string, state: string, detail: string): ClassifiedWording | null {
  const own = ownWording(detail) ?? CODES.get(code);
  if (own) return { stage: own, source: 'carrier_map' };
  const worded = classifyWording(state, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => ownWording(wording) ?? (code ? CODES.get(code) : undefined),
  gaps: [],
};
