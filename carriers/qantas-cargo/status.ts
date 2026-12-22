import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// One Cargo-IMP code can have two wordings (RCF is a transfer port's or the destination's), so the wording decides.
const ENTRIES: ReadonlyMap<string, { stage: Stage | null; note?: string }> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), { stage: entry.stage as Stage | null, note: entry.note }]));

/** The milestone's wording without the flights the adapter adds to it. */
const milestone = (wording: string): string => wording.replace(/ \([a-z0-9]{3,8}(?:, [a-z0-9]{3,8})*\)$/, '');

/** Qantas Freight's milestones, as its tracking glossary words them, and those that keep the stage before them. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => ENTRIES.get(milestone(wording))?.stage ?? undefined,
  gaps: [],
  gapNote: (_code, wording) => {
    const entry = ENTRIES.get(milestone(wording));
    return entry && entry.stage === null ? entry.note : undefined;
  },
  wholeWording: true,
};
