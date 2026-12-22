/**
 * iTao Express's rows: the FlowLink system's code (`CNCode`) with the firm's text. Its own rows carry no
 * code, so the text decides.
 */
import { flowlinkStatusMap } from '../jdxexpress/flowlinkStatus.js';
import statuses from './statuses.json' with { type: 'json' };

export const statusMap = flowlinkStatusMap(statuses.entries);
