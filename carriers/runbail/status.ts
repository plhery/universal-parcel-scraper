import type { Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import correiosStatuses from '../correios-br/statuses.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// China Post names its offices in brackets; an entry lists each as 【…】.
const OFFICE = /【[^】]*】/gu;
// A Correios wording that stops before its place, as "Objeto recebido em".
const OPEN_ENDED = /\s(?:em|de|para|no|na|ao|à)$/u;

/** Correios's stage for each of its wordings that has one stage, in `normalizeStatusWording` form. */
const CORREIOS = (() => {
  const stages = new Map<string, Stage | null>();
  for (const { wording, stage } of correiosStatuses.entries as readonly { wording: string; stage?: string | null }[]) {
    const key = normalizeStatusWording(wording);
    const known = stages.get(key);
    stages.set(key, !stage || (known !== undefined && known !== stage) ? null : stage as Stage);
  }
  return stages;
})();

// Correios's statuses as the line copies them, the longest first: Runbai's entries in Portuguese and Correios's own.
const CORREIOS_STATUSES = [...new Set([
  ...statuses.entries.filter((entry) => entry.language === 'pt').map((entry) => normalizeStatusWording(entry.wording)),
  ...CORREIOS.keys(),
])].filter((wording) => !wording.includes('. ') && !OPEN_ENDED.test(wording)).sort((a, b) => b.length - a.length);

/** How long the Correios status a text opens with is, or 0 when it opens with none. */
export function correiosStatusLength(text: string): number {
  const lower = text.toLocaleLowerCase('en-US');
  const status = CORREIOS_STATUSES.find((wording) => lower.startsWith(wording) && !/[\p{L}\p{N}]/u.test(lower.charAt(wording.length)));
  return status?.length ?? 0;
}

/** The wording a row is listed under: each bracketed office as 【…】. */
export const runbailKey = (wording: string): string => wording.replace(OFFICE, '【…】');

/**
 * The stage Runbai's map gives a row, by its `normalizeStatusWording` wording: the whole wording,
 * else the Correios status it opens with; a Correios wording Runbai's map does not list takes
 * Correios's own stage. A row's kind code decides nothing.
 */
export function runbailStage(_code: string | null, wording: string): Stage | undefined {
  const key = runbailKey(wording);
  const length = correiosStatusLength(key);
  const status = length && length < key.length ? key.slice(0, length) : undefined;
  return WORDINGS.stage(key) ?? (status ? WORDINGS.stage(status) : undefined)
    ?? CORREIOS.get(key) ?? (status ? CORREIOS.get(status) : undefined) ?? undefined;
}

export const statusMap: CarrierStatusMap = { stage: runbailStage, gaps: [] };
