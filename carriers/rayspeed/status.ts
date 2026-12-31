import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { SPX_RETURN_CODES } from '../spx-id/codes.js';
import spx from '../spx-my/statuses.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const stages = new Map<string, Stage>();
for (const entry of statuses.entries) {
  if (entry.stage) stages.set(normalizeStatusWording(entry.wording), entry.stage as Stage);
}

/**
 * SPX's sentences, which RaySpeed copies without their codes for the parcels SPX delivers in Malaysia. A step SPX says in
 * one word ("Received") is none. A sentence SPX uses on the way out and on the way back counts for the way out, which its
 * map lists first.
 */
const relayed = new Map<string, { code: string; stage: Stage }>();
for (const { code, language, wording, stage } of spx.entries as readonly { code: string; language: string; wording: string; stage?: string }[]) {
  const sentence = sentenceOf(normalizeStatusWording(wording));
  if (language === 'en' && stage && sentence.includes(' ') && !relayed.has(sentence)) relayed.set(sentence, { code, stage: stage as Stage });
}

/** A sentence without the hub or the reason SPX names after a colon. */
function sentenceOf(wording: string): string {
  return wording.replace(/:.*$/s, '').trim();
}

export function stageForWording(wording: string): Stage | undefined {
  const sentence = sentenceOf(wording);
  return stages.get(wording) ?? stages.get(sentence) ?? relayed.get(sentence)?.stage;
}

/** Whether a sentence is one SPX uses only for a parcel on its way back to the sender. */
export function isSpxReturn(wording: string): boolean {
  return SPX_RETURN_CODES.has(relayed.get(sentenceOf(wording))?.code ?? '');
}

/** The map reads a scan's wording, which comes without a code. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => stageForWording(wording),
  gaps: statuses.entries.flatMap(entry => ('stage' in entry && entry.stage ? [] : [{ wording: normalizeStatusWording(entry.wording), note: entry.note! }])),
};
