import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

// The staff type a step in Chinese, then its English with the container, the vessel or a day: "已装柜 F223-Container
// loading". The step in Chinese alone keys the row.
const stepOf = (wording: string): string => normalizeStatusWording(wording).split(' ')[0]!;

const STAGES = new Map(ENTRIES.flatMap(({ wording, stage }) => (stage ? [[stepOf(wording), stage as Stage] as const] : [])));
const GAPS = new Map(ENTRIES.flatMap(({ wording, stage, note }) => (stage ? [] : [[stepOf(wording), note ?? ''] as const])));

export const xiangtaiStage = (wording: string): Stage | undefined => STAGES.get(stepOf(wording));

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => xiangtaiStage(wording),
  gaps: [...GAPS].map(([wording, note]) => ({ wording, note })),
  gapNote: (_code, wording) => GAPS.get(stepOf(wording)),
};
