import { gelotraStatusMap, gelotraWordings } from '../redecarga/status.js';
import statuses from './statuses.json' with { type: 'json' };

/** Estelar Express's wordings, beyond the platform's. */
export const wordings = gelotraWordings(statuses.entries);

export const statusMap = gelotraStatusMap(wordings);
