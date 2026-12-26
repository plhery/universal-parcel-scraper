import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// State codes of the official app's widget reply. The app names three more
// (0052, 0055, 0061) without saying what they mean.
const STATES = new Map<string, Stage>([
  ['0011', 'in_transit'],
  ['0051', 'delivered'],
]);

// The words Sagawa's inquiry page gives a waybill's state.
const WORDS = new Map<string, Stage>([
  ['集荷', 'accepted'], ['輸送中', 'in_transit'], ['配達中', 'out_for_delivery'], ['保管中', 'in_transit'], ['配達完了', 'delivered'],
  // The office's note of a request for another delivery day or time, in the history a tracking service relays.
  ['日時変更受付', 'in_transit'],
]);

/** The state's word, in brackets before its sentence: 【輸送中】. */
const wordOf = (message: string): string => /^【([^【】]{1,20})】/.exec(message)?.[1]?.trim() ?? '';

/** The stage of a state: by its code, or for a code nobody has explained by its word, then by the shared rules on that word alone. */
export function sagawaStage(code: string, message: string): ClassifiedWording | null {
  const word = wordOf(message);
  const mapped = STATES.get(code) ?? WORDS.get(word);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const read = word ? classifyWording(word, 'in_transit') : null;
  return read && read.source !== 'none' ? read : null;
}

/**
 * What the map says about the widget's state. The three unexplained codes are not
 * declared as intentional gaps: one whose word says nothing stays unknown, and open
 * for review, until a reply shows what it means.
 */
export const statusMap: CarrierStatusMap = {
  // A tracking service gives the page's word alone, without the brackets.
  stage: (code, wording) => STATES.get(code ?? '') ?? WORDS.get(wordOf(wording) || wording.trim()),
  gaps: [],
};
