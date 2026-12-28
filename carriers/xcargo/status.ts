import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

interface State { description: string; stage: Stage }
const STATES: Readonly<Record<string, State>> = {
  '101': { description: 'Shipment registered', stage: 'registered' },
  // The first scan after the order's creation: X-Cargo takes the shipment in, before it is put in a container.
  '199': { description: 'Shipment accepted', stage: 'accepted' },
  '130': { description: 'Container closed', stage: 'in_transit' },
  '131': { description: 'Container opened', stage: 'in_transit' },
  // A station's receipt after the container leg, like Big Smart's own code 200, so the parcel is already in transit.
  '200': { description: 'Received at station', stage: 'in_transit' },
  '201': { description: 'At station', stage: 'in_transit' },
  '210': { description: 'At last-mile station', stage: 'in_transit' },
  '301': { description: 'Assigned to delivery route', stage: 'in_transit' },
  // "El paquete esta en transito", hours after the container closed.
  '225': { description: 'In transit', stage: 'in_transit' },
  // "Paquete intercambiado entre conductores": moved to another driver's last-mile route, still in the station's rounds.
  '361': { description: 'Handed over to another driver', stage: 'in_transit' },
  '303': { description: 'Out for delivery', stage: 'out_for_delivery' },
  '310': { description: 'Delivery attempted', stage: 'failed_attempt' },
  '311': { description: 'Recipient unavailable', stage: 'failed_attempt' },
  '206': { description: 'Returned to delivery station', stage: 'in_transit' },
  '207': { description: 'Awaiting another delivery route', stage: 'in_transit' },
  '360': { description: 'Delivered', stage: 'delivered' },
};

export function xcargoState(code: string): State | undefined { return STATES[code]; }
export const statusMap: CarrierStatusMap = {
  stage: code => code ? xcargoState(code)?.stage : undefined,
  gaps: [],
};
