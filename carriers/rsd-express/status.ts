import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { INTELINK_RELEASE_UNDONE } from '../chiao-international/status.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** A step of the company's own that moves nothing. */
export const HOLIDAY = { code: 'OQ', note: 'RSD names its OQ step 节假日, a holiday notice: the goods stay where the steps before it put them. Other tenants\' OQ is clearance.' };

/** RSD's status codes on the Intelink platform, as its company's guest status list names them. Other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code.toUpperCase()) : undefined), gaps: [INTELINK_RELEASE_UNDONE, HOLIDAY] };
