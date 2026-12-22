import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const STAGES: Readonly<Record<string, Stage>> = {
  AVAIL: 'registered', DEPSHIP: 'accepted', ARRTERM: 'in_transit', DEPARTERM: 'in_transit', DOCKED: 'in_transit',
  ARRZONE: 'in_transit', OUTFORDELV: 'out_for_delivery', ARRCONS: 'out_for_delivery', COMPLETE: 'delivered',
  // The driver's round that did not deliver and is to be tried again, and the shipment late, its consignee to be reached.
  ATTDELNORE: 'failed_attempt', SVCFAILURE: 'exception',
};
export const statusMap: CarrierStatusMap = { stage: code => code && Object.hasOwn(STAGES, code) ? STAGES[code] : undefined,
  gaps: ['DISP', 'ARRSHIP', 'DEPCONS', 'POSITION'].map(code => ({ code, note: 'Driver activity alone does not establish a shipment milestone.' })) };
