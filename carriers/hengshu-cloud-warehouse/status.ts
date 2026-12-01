import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Hengshu Cloud Warehouse's own map. No Hengshu Cloud Warehouse record has been seen, so it holds no code or wording: the
 * shared wording rules stage the scans they read.
 */
export const HENGSHU_CLOUD_WAREHOUSE_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A scan's stage by the shared wording rules, else nothing. */
export function hengshuCloudWarehouseStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
