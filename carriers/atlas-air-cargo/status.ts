import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker names each status by its three-letter Cargo-IMP code, worded by the page's script.
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));

/** The page's wording for a status code, by its flight type: T for a truck, else a flight. */
const WORDINGS: ReadonlyMap<string, readonly [flight: string, truck: string]> = new Map([
  ['RCT', ['Received From Another Carrier', 'Received From Another Carrier']],
  ['RCS', ['Received Cargo from Shipper', 'Received Cargo from Shipper']],
  ['DEP', ['Departed Flight', 'Departed Truck']],
  ['ULD', ['Departed Flight', 'Departed Truck']],
  ['ARR', ['Arrived', 'Arrived']],
  ['RCF', ['Received Cargo from Flight', 'Received Cargo from Truck']],
  ['NFD', ['Notification of Freight & Documents Ready', 'Notification of Freight & Documents Ready']],
  ['DLV', ['Delivered Cargo to Consignee', 'Delivered Cargo to Consignee']],
  ['TFD', ['Transferred Cargo to Another Airline', 'Transferred Cargo to Another Airline']],
  ['FOH', ['Freight On Hand', 'Freight On Hand']],
]);

export const atlasStage = (code: string): Stage | undefined => STAGES.get(code);
export const atlasWording = (code: string, truck: boolean): string | undefined => WORDINGS.get(code)?.[truck ? 1 : 0];

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? atlasStage(code) : undefined),
  gaps: statuses.entries.filter((entry) => !entry.stage).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
