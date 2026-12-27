import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// State codes of the official app's widget reply. The app names three more
// (0052, 0055, 0061) without saying what they mean.
const STATES = new Map<string, Stage>([
  ['0011', 'in_transit'],
  ['0051', 'delivered'],
]);

// The words Sagawa's inquiry page gives a waybill's state and the rows of its history.
const WORDS = new Map<string, Stage>(([
  // The label's data, before the collection.
  ['発送準備中', 'registered'], ['集荷', 'accepted'], ['輸送中', 'in_transit'], ['配達中', 'out_for_delivery'], ['保管中', 'in_transit'], ['配達完了', 'delivered'],
  // At the office where the recipient comes for it: its collection follows as a round and a delivery a minute apart.
  ['営業所受取', 'ready_for_pickup'],
  // The round that found nobody in, or no parcel locker it could use, and its parcel brought back to the office.
  ['ご不在', 'failed_attempt'], ['宅配BOX利用不可', 'failed_attempt'], ['持戻り', 'failed_attempt'],
  // The office's note of the recipient's request for another delivery day or time, another round, another place, or for the
  // parcel to be left at the door: no movement.
  ['日時変更受付', 'in_transit'], ['再配達受付', 'in_transit'], ['お申込【受取先変更】', 'in_transit'], ['置き配受付', 'in_transit'],
] as const).map(([word, stage]) => [normalizeStatusWording(word), stage]));

// What a word adds in brackets at its end: the place of a delivery, or the subject of a request.
const DETAIL = /\s*(【[^【】]*】)$/;

/** The state's word, in brackets before its sentence: 【輸送中】. */
const wordOf = (message: string): string => /^【([^【】]{1,20})】/.exec(message)?.[1]?.trim() ?? '';

/** What the map says of a word with what it adds, お申込【受取先変更】, or else without: 配達完了【宅配BOX】. */
const mappedWord = (word: string): Stage | undefined => WORDS.get(normalizeStatusWording(word.replace(DETAIL, '$1'))) ?? WORDS.get(normalizeStatusWording(word.replace(DETAIL, '')));

/** The stage of a state: by its code, or for a code nobody has explained by its word, then by the shared rules on that word alone. */
export function sagawaStage(code: string, message: string): ClassifiedWording | null {
  const word = wordOf(message);
  const mapped = STATES.get(code) ?? mappedWord(word);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const read = word ? classifyWording(word, 'in_transit') : null;
  return read && read.source !== 'none' ? read : null;
}

/**
 * What the map says about the widget's state or a word of the page's history. The three unexplained codes are not
 * declared as intentional gaps: one whose word says nothing stays unknown, and open
 * for review, until a reply shows what it means.
 */
export const statusMap: CarrierStatusMap = {
  // A tracking service gives the page's word alone, without the brackets.
  stage: (code, wording) => STATES.get(code ?? '') ?? mappedWord(wordOf(wording) || wording),
  gaps: [],
};
