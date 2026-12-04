/**
 * Los Dorados Cargo's row wordings, which its staff pick on ControlBox. Wording the map does not record goes through the shared
 * wording rules.
 */
import { controlboxStatusMap } from '../vimenpaq/rastreoStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const statusMap = controlboxStatusMap(statuses.entries);
