import { pickuppVocabulary } from '../pickupp/vocabulary.js';
import statuses from './statuses.json' with { type: 'json' };

/** Pickupp Singapore's portal labels, of the timeline's actions and of the order's displayed status. */
const vocabulary = pickuppVocabulary(statuses.entries);

/** A timeline action's label and stage; an action the portal does not label has none. */
export const pickuppSgAction = vocabulary.action;

export const statusMap = vocabulary.statusMap;
