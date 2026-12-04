/** Blue Leopard's rows: the LinkL system's state codes the tracking page's script names; other rows take the wording rules. */
import { linklStatusMap } from '../chijie-cross-border/linklStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const statusMap = linklStatusMap(statuses.entries);
