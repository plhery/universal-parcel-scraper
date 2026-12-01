/**
 * Jiachen International Express's rows: the FlowLink system's code (`CNCode`) with the firm's text. No row has been recorded yet, so
 * every text goes through the shared wording rules.
 */
import { flowlinkStatusMap } from '../jdxexpress/flowlinkStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const statusMap = flowlinkStatusMap(statuses.entries);
