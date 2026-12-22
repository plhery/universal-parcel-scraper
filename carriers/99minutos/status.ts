import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The tracker's status names, which the shipment's record and every history row carry, with the stage each
 * gives and the tracker's words for a history row, from its own table. 99minutos collects the parcel at the shop
 * (`Collecting`, `Collected`), keeps it at a station (`Warehouse`), moves it between cities (`Linehaul`) and
 * delivers it to the door (`ToDelivery`) or to one of its Punto99 (`ToP99`), where the recipient collects it
 * (`P99`). A parcel from abroad clears customs first and is then handed to a local company, and a shop's stock
 * is prepared at a fulfilment centre.
 */
const STATUSES = new Map(statuses.entries.map(({ code, wording, stage }) => [code, { wording, stage: stage as Stage }]));

/**
 * Codes of the record that are an incident whatever its status name: a theft, a cancellation, damage and two
 * the developer documentation leaves unnamed.
 */
const INCIDENT_CODES: ReadonlySet<number> = new Set([8001, 8002, 8003, 8004, 8006]);

/** The stage a status name gives, if the map knows it. */
export function ninetynineStage(code: string): Stage | undefined {
  return STATUSES.get(code)?.stage;
}

/** The tracker's wording for a status name, if it has one. */
export function ninetynineWording(code: string): string | undefined {
  return STATUSES.get(code)?.wording;
}

/** Whether a record's numeric code is an incident. */
export function ninetynineIncident(code: unknown): boolean {
  return typeof code === 'number' && INCIDENT_CODES.has(code);
}

/** What the map says about one row, by its status name. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? ninetynineStage(code) : undefined),
  gaps: [],
};
