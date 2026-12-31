import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** A state of the tracker: its English wording on the public page, and its stage when it has one. */
interface LionStatus {
  readonly en: string;
  readonly stage?: Stage;
}

// The groups the tracking page files a number under, in its English. "Pre-alert" (预警 in Chinese)
// can be an advance notice or a warning, so it sets no stage of its own; a parcel that is not
// found has none either.
const GROUPS: ReadonlyMap<string, LionStatus> = new Map<string, LionStatus>([
  ['NOT_FOUNT', { en: 'No information available.' }],
  ['PRECESSING', { en: 'Processing', stage: 'registered' }],
  ['WARNING', { en: 'Pre-alert' }],
  ['IN_TRANSIT', { en: 'In transit.', stage: 'in_transit' }],
  ['RETURNED_BACK', { en: 'Returned', stage: 'returned' }],
  ['DELIVERED', { en: 'Delivered', stage: 'delivered' }],
]);

// The steps of the page's route rail, which a scan names as its icon. Dispatch covers the last mile
// up to the delivery, so it says no more than in transit.
const RAIL: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['HUB', 'accepted'],
  ['TRANSPORT', 'in_transit'],
  ['AIRPORT', 'in_transit'],
  ['CUSTOMS', 'customs'],
  ['DISPATCH', 'in_transit'],
  ['DELIVERED', 'delivered'],
]);

// The scan codes seen in replies, with 360Lion's English for each. `WSO` codes are scans at origin
// and `WSD` codes at destination.
const SCANS: ReadonlyMap<string, LionStatus> = new Map<string, LionStatus>([
  // The order's data, then the pickup at the shipper's warehouse, 360Lion's acceptance, and its
  // operation hub. The departure from the hub names the last mile's tracking number, shown here as
  // <number>: the code stages the scan whatever the number.
  ['IR', { en: 'shipment information received', stage: 'registered' }],
  ['IR01', { en: "pick up at shipper's warehouse", stage: 'accepted' }],
  // The hub taking the parcel in, which can be its first scan: 360Lion has it, as the route rail's hub step says.
  ['AR', { en: 'package received in operation hub', stage: 'accepted' }],
  ['AF', { en: 'package processed in operation hub', stage: 'in_transit' }],
  ['DF', { en: 'package left operation hub (lastmile tracking number <number> )', stage: 'in_transit' }],
  ['WSO04', { en: 'departed from airport', stage: 'in_transit' }],
  // The hand-over to the flight, and the last mile's line haul between its hubs.
  ['WSO05', { en: 'package handover to air transport', stage: 'in_transit' }],
  ['WSD17', { en: 'Inicio de fase de transporte troncal-local.', stage: 'in_transit' }],
  // The transit country's customs letting the parcel out, the day after the flight from China, the way through
  // that country, and the gateway's release to the destination country, an hour before the landing there.
  ['CD001', { en: 'Salida de Aduana', stage: 'in_transit' }],
  ['WSI01', { en: 'International Transit', stage: 'in_transit' }],
  ['WSO111', { en: 'International Gateway released', stage: 'in_transit' }],
  // The destination's customs, then its release of the parcel or the last mile's pickup of it there.
  ['CD01', { en: 'in customs clearance', stage: 'customs' }],
  ['CD02', { en: 'customs clearance completed', stage: 'in_transit' }],
  ['WSD00', { en: 'arrived at airport', stage: 'in_transit' }],
  ['WSD02', { en: 'handover to lastmile', stage: 'in_transit' }],
  ['WSD051', { en: 'Arrived at sorting center', stage: 'in_transit' }],
  // The last mile's distribution centre (CEDI) receiving the parcel after its pickup from customs.
  ['WSD022', { en: 'INGRESO A CEDI', stage: 'in_transit' }],
  ['WSD050', { en: 'package on the way to delivery office', stage: 'in_transit' }],
  ['WSD05', { en: 'package arrived at delivery office', stage: 'in_transit' }],
  // The delivery office's first scan of the parcel, after which it can still be told as arrived there (WSD05).
  ['WSD021', { en: 'Primer escaneo en estación (DS)', stage: 'in_transit' }],
  // The parcel given to a courier, between that first scan and its leaving the office's depot (WSD050): no round yet.
  ['WSD66', { en: 'Asignación al mensajero', stage: 'in_transit' }],
  ['WSD06', { en: 'out for delivery', stage: 'out_for_delivery' }],
  // An incident marked on the way, its reason in brackets, as the parcel damaged with pieces missing; the parcel can go
  // on after it.
  ['WSDE01', { en: 'Incidente en transito', stage: 'exception' }],
  // The recipient refused the parcel at the door ("Rechazado por el cliente en la entrega"): each code of a delivery
  // incident has one reason.
  ['WSD18', { en: 'Incidencia de entrega', stage: 'exception' }],
  // The courier's round that did not deliver, its reason in brackets, as the recipient not answering.
  ['WSD22', { en: 'Incidencia de entrega', stage: 'failed_attempt' }],
  // The same incident under another code, hours after the courier took the parcel out: "Dirección incorrecta".
  ['WSD25', { en: 'Incidencia de entrega', stage: 'failed_attempt' }],
  // The parcel left at a shop for its recipient, once the rounds gave up; 360Lion can still file it under "Pre-alert".
  ['WSD37', { en: 'Disponible en tienda', stage: 'ready_for_pickup' }],
  // The courier's hand-over, the last scan of a parcel filed under "Delivered".
  ['CC', { en: 'entregado', stage: 'delivered' }],
  // The return's start once the last mile gave up, from which 360Lion files the parcel under "Returned".
  ['WSD40', { en: 'Inicio de devolución', stage: 'returned' }],
]);

// J&T Express Brazil's own wordings under the code of the clearance: its notice of the parcel on the way to the
// destination, and customs letting the parcel go.
const CLEARANCE_WORDINGS: ReadonlyMap<string, LionStatus> = new Map<string, LionStatus>(([
  { en: 'Pacote pre alertado para o destino', stage: 'in_transit' },
  { en: 'A remessa foi desembaraçada pela aduana', stage: 'in_transit' },
] satisfies LionStatus[]).map((status) => [normalizeStatusWording(status.en), status]));

/** A group the page files a number under, by its code. */
export function lionGroup(code: string): LionStatus | undefined {
  return GROUPS.get(code);
}

/** A step of the page's route rail, by its name. */
export function lionRail(name: string): Stage | undefined {
  return RAIL.get(name);
}

/** A scan seen in replies, by its code, and by the wording the page shows where the code covers several steps. */
export function lionScan(code: string, wording = ''): LionStatus | undefined {
  return (code === 'CD01' ? CLEARANCE_WORDINGS.get(normalizeStatusWording(wording)) : undefined) ?? SCANS.get(code);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? (lionScan(code, wording) ?? GROUPS.get(code))?.stage : undefined),
  gaps: [
    { code: 'WARNING', note: 'The page\'s "Pre-alert" group, 预警 in Chinese, which can be an advance notice or a warning: the scans decide the stage.' },
    { code: 'NOT_FOUNT', note: 'The group of a number the tracker does not know, which the adapter reports as not found.' },
  ],
};
