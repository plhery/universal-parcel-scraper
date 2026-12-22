import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Known { readonly code: string; readonly stage: Stage | null }

// The reply has a milestone's wording alone; its Cargo-IMP code is the one the tracker's own script gives the wording.
const WORDED: ReadonlyMap<string, Known> = new Map(statuses.entries.map(({ code, wording, stage }) =>
  [wording.toLowerCase(), { code, stage: stage as Stage | null }]));
const CODED: ReadonlyMap<string, Stage | null> = new Map([...WORDED.values()].map(({ code, stage }) => [code, stage]));

/** The code of a milestone and the stage it gives, a wording the tracker's script lacks by the shared rules. */
export function aviancaStatus(wording: string): { code?: string; staged: ClassifiedWording | null } {
  const known = WORDED.get(wording.toLowerCase());
  if (known) return { code: known.code, staged: known.stage ? { stage: known.stage, source: 'carrier_map' } : null };
  const worded = classifyWording(wording, 'in_transit');
  return { staged: worded.source === 'none' ? null : worded };
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code.toUpperCase()) ?? undefined : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
