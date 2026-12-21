import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The line that carries some Niumai firms' parcels abroad names the country it sends the parcel to: "Acceptance, Sent
 * To …", a day after the firm's sorting centre sent the parcel on, so a hand-over on the way, not the acceptance.
 */
export const NIUMAI_SENT_TO = /^Acceptance,\s*Sent To\s+([A-Z][A-Z .'-]{1,40})$/i;

// The rows of an air line on Niumai's system: the order's data, the sorting centre, the export clearance done before the
// flight, the flight and the import clearance.
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['Shipment information received', 'registered'],
  ['Shipment inbound in sorting center', 'in_transit'],
  ['Departed from sorting center', 'in_transit'],
  ['Export Customs Clearance Completed Successfully', 'in_transit'],
  ['Arrived At The Port Of Origin', 'in_transit'],
  ['Departed From Port Of Origin', 'in_transit'],
  ['Arrived At Destination Country Airport', 'in_transit'],
  ['Customs Clearance In Process', 'customs'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
// Its central warehouse (中心仓) sending the parcel on, with the last-mile carrier's number after it.
const WAREHOUSE_DEPARTURE = /^departed zhongxincang facility, carrier tracking number: ?(?:…|[a-z0-9]{6,40})$/i;

/**
 * The map of every firm on Niumai's order system, which words its rows alike. Rows it does not read take the shared
 * wording rules.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording): Stage | undefined => (NIUMAI_SENT_TO.test(wording) || WAREHOUSE_DEPARTURE.test(wording) ? 'in_transit'
    : WORDINGS.get(normalizeStatusWording(wording))),
  gaps: [],
};
