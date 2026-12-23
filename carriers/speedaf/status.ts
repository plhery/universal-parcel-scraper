import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Speedaf's scan `action` codes. The labels come from the action list in
 * Speedaf's WooCommerce plugin; 80, 191, 350, 361, 375, 376 and the overland
 * route's 192 and 240 to 254 are codes its tracker uses that the plugin does not list.
 */
const ACTIONS: ReadonlyMap<string, Stage> = new Map([
  ['10', 'registered'], // Booked.
  ['-10', 'exception'], // Cancelled.
  ['150', 'accepted'], // Booked in at a Chinese warehouse.
  ['181', 'in_transit'], // Packed into a bag.
  ['190', 'in_transit'], // Out of the warehouse.
  ['191', 'in_transit'], // Handed over for the flight.
  ['402', 'in_transit'], // Export declaration, at origin: a step on the way, as export clearances read elsewhere.
  ['220', 'in_transit'], // Flight departed.
  // The overland route from China to Central Asia: a truck in China, the border town, the export
  // formalities there, the border crossing, the destination's port of entry, then its import
  // clearance, which takes days, and its end.
  ['192', 'in_transit'], // Transporting within China.
  ['240', 'in_transit'], // Arrived in the border town.
  ['241', 'in_transit'], // Export formalities in process: a step on the way, as 402.
  ['250', 'in_transit'], // Export formalities completed.
  ['251', 'in_transit'], // Passed through the port, shipped on to the destination.
  ['252', 'in_transit'], // Arrived at the destination's port.
  ['253', 'customs'], // Import formalities started.
  ['254', 'in_transit'], // Import formalities completed.
  ['230', 'in_transit'], // Flight arrived.
  ['350', 'customs'], // Collected from the airport for import clearance.
  ['360', 'customs'], // Import clearance, a duty to pay, or a customs query.
  ['361', 'customs'], // Duty paid; clearance goes on.
  ['401', 'exception'], // Customs exception.
  ['370', 'in_transit'], // Cleared.
  ['375', 'in_transit'], // Delivered to the central warehouse in the destination country.
  ['376', 'in_transit'], // Arrived at a Speedaf distribution centre.
  ['80', 'in_transit'], // Held for a stock count; the tracker words it "In Transit".
  // Collected. Parcels from China get it at the destination's first site,
  // after clearance, so it is movement there and not a first acceptance.
  ['1', 'in_transit'],
  ['2', 'in_transit'], // Departed a site or distribution centre.
  ['3', 'in_transit'], // Arrived at a site or distribution centre.
  ['4', 'out_for_delivery'],
  ['16', 'ready_for_pickup'], // Booked in at a third-party pickup point.
  ['18', 'ready_for_pickup'], // Arrived at a Speedaf pickup site, to collect with a code.
  ['5', 'delivered'], // Signed for, at the door or at a pickup site.
  ['-710', 'exception'], // Being returned.
  ['730', 'returned'], // Back at the warehouse that returns it.
]);

/** Issue scans (-1), by the reason in their sub-action. */
const ISSUES: ReadonlyMap<string, Stage> = new Map([
  ['-1:IP01', 'failed_attempt'], // The recipient did not answer the courier.
  ['-1:IP05', 'exception'], // The recipient refused the parcel.
  ['-1:IP06', 'failed_attempt'], // The recipient had the delivery moved to another day.
  ['-1:IP14', 'exception'], // A problem whose reason is "Others": nothing says the parcel moves on.
  ['-1:IP03', 'in_transit'], // The delivery address changes: the parcel goes back through the hub to the new address's site.
  ['-1:5577', 'customs'], // The recipient has not paid the duty yet.
]);

/**
 * "Parcel on the way" (90), written at the same minute as a pending-tax scan
 * (360:36001), again each day the duty stays unpaid: a notice, not a movement.
 */
const NOTICES: ReadonlySet<string> = new Set(['90']);
const NOTICE_NOTE = 'Written with each pending-tax scan, at the same minute: a notice, not a movement, so it keeps the stage of the scan before it.';

/** The stage Speedaf's codes give a scan code, `action` or `action:subAction`. */
export function speedafMappedStage(code: string): Stage | undefined {
  return ISSUES.get(code) ?? ACTIONS.get(code.replace(/:.*$/, ''));
}

/** Whether a scan's code says that the parcel goes back to its sender, which its words ("Transported to the warehouse，【Return Overdue】") do not. */
export const isSpeedafReturning = (code: string): boolean => code.replace(/:.*$/, '') === '-710';

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function speedafStage(code: string, wording: string): ClassifiedWording | null {
  if (NOTICES.has(code)) return null;
  const mapped = speedafMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? speedafMappedStage(code) : undefined),
  gaps: [
    { code: '-1', note: 'An issue scan without a reason in its sub-action. The plugin labels the action invalid.' },
    { code: '-2', note: 'The page hides these scans unless the waybill carries its exception flag; their meaning is not documented.' },
    { code: '90', note: NOTICE_NOTE },
    { code: '-1:IP08', note: 'The recipient collecting the parcel themselves, written a second after it arrived at the pick-up site and before the site asks them to come: a choice, not a scan, so it keeps the stage of the scan before it.' },
  ],
};
