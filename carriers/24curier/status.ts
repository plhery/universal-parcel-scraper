/**
 * The statuses and rows of a CourierManager tracker, shared by every courier on the platform.
 *
 * The page names the shipment's status as the platform stores it. CourierManager's API
 * documentation (https://app.couriermanager.eu/cscourier/Main?apiDocs=true) lists the statuses in
 * English and the Romanian names Romanian couriers use: initial (draft), neridicat (uncollected),
 * in_curs (active), avizat (notified, after a failed delivery attempt), livrat (delivered),
 * returnat (returned), anulat (cancelled before pickup) and exceptie (exception). A courier's
 * archived page showed `livrare` with its rail on the step before delivery and a newest row
 * saying the courier was out delivering.
 *
 * A row is the courier's wording for one of the platform's events. The Romanian rows below were
 * seen in a public reply of another courier on the platform (Team Courier, `appcont=27`): the
 * shipment's data entered and the status neridicat, ready for the courier to collect. Other
 * wording falls to the shared rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const STATUSES: readonly (readonly [Stage, readonly string[]])[] = [
  ['registered', ['initial', 'draft', 'neridicat', 'uncollected']],
  ['in_transit', ['in curs', 'active', 'in transit']],
  ['out_for_delivery', ['livrare']],
  ['failed_attempt', ['avizat', 'notified']],
  ['delivered', ['livrat', 'delivered']],
  ['returned', ['returnat', 'returned']],
  ['exception', ['anulat', 'canceled', 'cancelled', 'exceptie', 'exception']],
];
// A delivery, a return or a cancellation ends the shipment's statuses.
const FINAL = new Set(['livrat', 'delivered', 'returnat', 'returned', 'anulat', 'canceled', 'cancelled']);

const ROWS: readonly (readonly [Stage, readonly string[]])[] = [
  // The shipment's data entered the system, and it waits for the courier to collect it.
  ['registered', ['Datele expedierii au intrat in sistem', 'Expedierea este gata de ridicare']],
];

const statusKey = (name: string): string => normalizeStatusWording(name.replaceAll('_', ' '));
const STATUS_STAGES: ReadonlyMap<string, Stage> = new Map(STATUSES.flatMap(([stage, names]) => names.map((name) => [name, stage] as const)));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ROWS.flatMap(([stage, names]) =>
  names.map((name) => [normalizeStatusWording(name), stage] as const)));

/** The stage of the platform's status name, as the page shows it, or undefined for a name it does not list. */
export function courierManagerStatusStage(name: string): Stage | undefined {
  return STATUS_STAGES.get(statusKey(name));
}

/** Whether the platform's status ends the shipment: delivered, returned or cancelled. */
export function isFinalCourierManagerStatus(name: string): boolean {
  return FINAL.has(statusKey(name));
}

/** The stage a row's wording has on the platform, or undefined for a wording not seen. */
export function courierManagerMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

/** A row's stage: its wording as the platform's couriers word it, else the shared wording rules, else nothing. */
export function courierManagerStage(wording: string): ClassifiedWording | null {
  const mapped = courierManagerMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => courierManagerMappedStage(wording),
  gaps: [],
  wholeWording: true,
};
