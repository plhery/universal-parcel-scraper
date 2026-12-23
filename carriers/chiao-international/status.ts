import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** A step that undoes a release, which leaves the goods where the steps before it put them. */
export const INTELINK_RELEASE_UNDONE = { code: 'JSC', note: 'The platform\'s 取消出货放行 withdraws a dispatch release: the goods stay where the steps before it put them.' };

/** The platform's codes for goods on their way back to the shipper: 代理退件, 国外退件 and 退件提回香港仓. RT 退返客户 says the shipper has them. */
export const INTELINK_WAY_BACK: ReadonlySet<string> = new Set(['EOJ', 'EOT', 'TJTH']);

/** CHIAO's status codes on the Intelink platform, as its company's guest status list names them. Other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code.toUpperCase()) : undefined), gaps: [INTELINK_RELEASE_UNDONE] };
