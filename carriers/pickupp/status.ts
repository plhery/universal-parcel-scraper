import { pickuppVocabulary } from './vocabulary.js';
import statuses from './statuses.json' with { type: 'json' };

/** Pickupp Hong Kong's portal labels, of the timeline's actions and of the order's displayed status, in English and Chinese. */
const vocabulary = pickuppVocabulary(statuses.entries);

/** A timeline action's English label and stage; an action the portal does not label has none. */
export const pickuppAction = vocabulary.action;

export const statusMap = vocabulary.statusMap;
