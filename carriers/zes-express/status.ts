import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string }
const key = (code: string | null, wording: string) => `${code ?? ''}\0${normalizeStatusWording(wording)}`;
const ENTRIES: readonly Entry[] = statuses.entries;
const MAP: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter(x => x.wording && x.stage)
  .map(x => [key(x.code ?? null, x.wording!), x.stage as Stage]));
const GAP = normalizeStatusWording('Партионный');

// The recipient or the signature a Russian delivery names after its milestone: "Вручение адресату; Получатель: …".
const RECIPIENT = /(?:^|\s*[,;:—–-]\s*|\s+)(?:получатель|получил[а]?|фио\s+получателя|подпись)\s*[:：]\s*(.*)$/iu;
const milestone = (wording: string) => wording.replace(RECIPIENT, '').trim();

/** Whoever a delivery's wording names, without the phone number after the name. */
export const zesExpressRecipient = (wording: string): string => (RECIPIENT.exec(wording)?.[1] ?? '').split(/[,;+\d]/)[0]!.trim();

export function zesExpressStage(words: string, code: string): ClassifiedWording | null {
  const wording = milestone(words);
  const stage = MAP.get(key(code, wording));
  if (stage) return { stage, source: 'carrier_map' };
  if (!code && normalizeStatusWording(wording) === GAP) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => MAP.get(key(code, milestone(wording))),
  gaps: [{ wording: GAP, note: 'A bulk-processing label, without a delivery milestone of its own.' }],
};
