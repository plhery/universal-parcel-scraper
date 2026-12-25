import { HUALEI_ZONE, type HualeiRow, type HualeiZoneClock } from '../gzyl/hualei.js';

// The line's record of the order, and Colissimo's of the label it made at that moment, whose accents the platform can lose.
const ORDER = /^shipment information received\.?$/i;
const LABEL = /^votre colissimo va bient/i;
const EIGHT_HOURS_MS = 8 * 3_600_000;
const SAME_MOMENT_MS = 60_000;

/** The order's record, written on UTC, shown on Beijing's clock as the line's other rows. */
const ON_UTC: HualeiZoneClock = { zone: HUALEI_ZONE, basis: 'carrier', misread: { zone: 'UTC', as: HUALEI_ZONE } };
/** Colissimo's record, written on Beijing's clock, shown on its own. */
const ON_BEIJING: HualeiZoneClock = { zone: 'Europe/Paris', basis: 'carrier', misread: { zone: HUALEI_ZONE, as: HUALEI_ZONE } };

const wall = (row: HualeiRow): number => Date.parse(`${row.clock.trim().replace(' ', 'T')}Z`);

/**
 * How a row's clock reads. The order and Colissimo's label are one moment, which the record gives eight hours apart:
 * on UTC and on Beijing's clock, whose distance never changes, as Paris's does. Any other row names no clock.
 */
export function junheClock(row: HualeiRow, rows: readonly HualeiRow[]): 'wall' | HualeiZoneClock {
  const twins = (order: HualeiRow, label: HualeiRow) => Math.abs(wall(label) - wall(order) - EIGHT_HOURS_MS) <= SAME_MOMENT_MS;
  if (ORDER.test(row.content.trim())) return rows.some((other) => LABEL.test(other.content.trim()) && twins(row, other)) ? ON_UTC : 'wall';
  if (LABEL.test(row.content.trim())) return rows.some((other) => ORDER.test(other.content.trim()) && twins(other, row)) ? ON_BEIJING : 'wall';
  return 'wall';
}
