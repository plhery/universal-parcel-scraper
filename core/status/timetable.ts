import { normalizeStatusWording } from './statusMap.js';

/**
 * The steps a forwarder writes a fixed number of hours after the one before, whether or not the parcel took them. Until
 * another carrier scans the parcel they are the forwarder's plan for it; one dated after that scan is contradicted by it,
 * as a customs release after the delivery carrier's first sorting centre, and only a consumer that holds both
 * carriers' scans can tell.
 */
const TIMETABLES: Readonly<Record<string, RegExp>> = {
  // Each a whole number of hours after TopYou's row before it, plus one to ten minutes; its receipts, its warehouse's scans
  // and the scans it relays fall at any minute.
  topyou: new RegExp(`^(?:${[
    'shipment started the customs clearance process at (?:origin|destination)', 'shipment completed the customs clearance process at destination',
    'shipment arrived in the destination country', 'arrived at airport of the original country', 'departed from airport to destination country',
    'arrived at destination airport', 'departed from customs', 'parcel in transit', '(?:export|import) customs clearance (?:completed|and customs release)',
    'awaiting international departure', 'departed country/region of origin', 'arrived in destination country/region',
    'the destination port cargo terminal notifies the delivery', 'customs clearance warehouse (?:entry|outbound)',
    'cargo handling completed, awaiting final delivery', 'hand over to airline',
    'airline (?:arrived at (?:transit|destination) country|departed from transit)(?: or district(?: country)?)?',
  ].join('|')})\\.?$`),
};

/** Whether the carrier writes this scan by its timetable, not from a scan of the parcel. */
export function timetabled(carrier: string, description: string | null | undefined): boolean {
  return Boolean(description && Object.hasOwn(TIMETABLES, carrier) && TIMETABLES[carrier]!.test(normalizeStatusWording(description)));
}
