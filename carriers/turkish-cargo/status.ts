import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The booking of a flight, which is no handling of the goods. */
export const BOOKED = 'BKD';

const WORDINGS: ReadonlyMap<string, string> = new Map(statuses.entries.map(entry => [entry.code, entry.wording]));

/**
 * The stage of each IATA Cargo-IMP status code the tracker names a row by. The codes the tracker
 * has not shown yet are read as the standard defines them.
 */
const STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ...statuses.entries.map(entry => [entry.code, entry.stage as Stage] as const),
  // Freight on hand: at the warehouse before its acceptance checks end.
  ['FOH', 'accepted'],
  ['TFD', 'in_transit'],
  ['RCT', 'in_transit'],
  ['TRM', 'in_transit'],
  ['CRC', 'customs'],
  ['DDL', 'delivered'],
]);

/** Codes that keep the stage before them: a flight's manifest or loading plan, papers handed over, a discrepancy. */
const KEEPS_STAGE: ReadonlyMap<string, string> = new Map([
  ['MAN', 'A flight manifest records an assignment before the departure, so it keeps the stage before it.'],
  ['PRE', 'The goods are prepared for loading on a flight that has not left, so it keeps the stage before it.'],
  ['AWD', 'The arrival documents are handed to the consignee or its agent while the goods stay at the terminal, so it keeps the stage before it.'],
  ['DIS', 'A discrepancy names pieces offloaded, missing, found or overcarried; the rest of the waybill moves on, so it keeps the stage before it.'],
]);

export const turkishCargoStage = (code: string): Stage | undefined => STAGES.get(code);
export const turkishCargoWording = (code: string): string | undefined => WORDINGS.get(code);

export const statusMap: CarrierStatusMap = {
  stage(code) {
    if (!code || code === 'NFD' || code === 'DLV') return undefined;
    return turkishCargoStage(code);
  },
  gaps: [
    ...[...KEEPS_STAGE].map(([code, note]) => ({ code, note })),
    { code: 'NFD', note: 'A notice for collection leaves the goods ready only at the waybill\'s destination, which the row does not name.' },
    { code: 'DLV', note: 'A delivery hands the goods over only at the waybill\'s destination, which the row does not name; elsewhere it is a transfer.' },
  ],
};
