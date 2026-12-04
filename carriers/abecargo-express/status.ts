/**
 * Abecargo Express's row wordings, which its staff pick on ControlBox. None has been recorded yet, so every wording goes
 * through the shared wording rules.
 */
import { controlboxStatusMap } from '../vimenpaq/rastreoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const statusMap = controlboxStatusMap(statuses.entries);
