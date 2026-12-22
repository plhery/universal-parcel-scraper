import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The stage of a sentence's bold words, "departed" or "received on flight", which can go on: "delivered to consignee". */
export const gulfStage = (status: string): Stage | undefined =>
  (statuses.entries.find(({ code }) => status === code || status.startsWith(`${code} `))?.stage ?? undefined) as Stage | undefined;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? gulfStage(code.toLowerCase()) : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
