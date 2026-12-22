import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { SPX_CODES } from '../spx-id/codes.js';

// Status codes of the legacy feed. An on-hold row names its reason only in prose.
const LEGACY: Readonly<Record<string, Stage>> = {
  Created: 'registered', DOP_Received: 'accepted', FMHub_Pickup_Done: 'accepted', SOC_Pickup_Done: 'accepted',
  SP_Pickup_Pending_Handover: 'accepted', SP_Pickup_Handover_to_Station: 'in_transit',
  FMHub_Received: 'in_transit', FMHub_LHTransporting: 'in_transit', SOC_Received: 'in_transit',
  SOC_LHTransporting: 'in_transit', LMHub_Received: 'in_transit', Delivering: 'out_for_delivery',
  OnHold: 'exception', Delivered: 'delivered',
};

// Scans at SPX's own facilities, ports and service points, whose coordinates are
// read. A pickup's or a delivery's are a person's.
const FACILITY_CODES = new Set(['F098', 'F199', 'F200', 'F206', 'F230', 'F239', 'F299', 'F300', 'F339',
  'F341', 'F360', 'F430', 'F440', 'F441', 'F445', 'F450', 'F510', 'F515', 'F540', 'F541', 'F580', 'F599']);

/**
 * The stage of a code: the order endpoint's are SPX's shared ones, the legacy feed's its own. A code
 * neither knows falls to the shared wording rules.
 */
export function spxPhStage(code: string, legacy = false): Stage | undefined {
  if (!legacy) return SPX_CODES.get(code);
  return Object.hasOwn(LEGACY, code) ? LEGACY[code] : undefined;
}

export function isSpxPhFacilityCode(code: string): boolean {
  return FACILITY_CODES.has(code);
}

/**
 * What the map says about one scan: its tracking code, or a legacy row's status name; the two
 * never share a value. A code neither lists took the shared wording rules, so it stays open.
 */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? spxPhStage(code) ?? spxPhStage(code, true) : undefined), gaps: [] };
