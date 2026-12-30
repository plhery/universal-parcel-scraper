import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The export is cancelled and the item goes back to its sender; the parser reads the scans after it so. */
export const EXPORT_CANCELLED = '出口國際郵件交寄註銷';
export const EXPORTED = '已出口－資料詳如右方';
/** The export, as the shorter list for UC letter post words it. */
export const EXPORTED_SHORT = '出口';
/** The arrival in the destination country the shorter list forecasts: a planned step, dated, but not a scan. */
export const EXPECTED_ARRIVAL = '預計抵達寄達國';
const WORDING = new Map<string, Stage>([
  ['交寄郵件', 'accepted'], ['運輸途中', 'in_transit'], ['安排投遞中', 'in_transit'],
  ['郵件投遞中', 'out_for_delivery'], ['郵件候領中', 'ready_for_pickup'], ['到達出口互換局', 'in_transit'], [EXPORTED, 'in_transit'],
  ['郵袋接收', 'in_transit'], ['到達寄達國互換局', 'in_transit'], ['到達寄達地互換局', 'in_transit'], ['海關查驗', 'customs'], ['離開進口局', 'in_transit'],
  ['離開寄達國互換局', 'in_transit'], ['離開寄達地互換局', 'in_transit'], ['到達寄達國投遞局', 'in_transit'], ['到達寄達地投遞局', 'in_transit'], ['投遞不成功', 'failed_attempt'],
  ['投遞不成功／郵件轉運中', 'failed_attempt'], ['投遞成功', 'delivered'],
  [EXPORT_CANCELLED, 'exception'],
  // The shorter list the tracker answers UC letter post with.
  ['承運商已承攬，運輸途中', 'in_transit'], ['封發', 'in_transit'], [EXPORTED_SHORT, 'in_transit'],
  ['抵達寄達國互換局', 'in_transit'],
]);
/**
 * The stage a scan at Chunghwa Post's own branches takes once the export is cancelled and the item goes back:
 * a move, a round or the wait to be collected is the return under way, an exception, and a delivery is the item back with its sender.
 */
export function chunghwaPostReturnStage(stage: string | undefined): Stage | undefined {
  if (stage === 'delivered') return 'returned';
  return stage === 'in_transit' || stage === 'out_for_delivery' || stage === 'ready_for_pickup' ? 'exception' : undefined;
}

export function chunghwaPostStage(wording: string): ClassifiedWording | null {
  const stage = WORDING.get(wording);
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}
export const statusMap: CarrierStatusMap = {
  // A scan's reason and follow-up stand in brackets after its wording.
  stage: (_code, wording) => WORDING.get(wording) ?? WORDING.get(wording.replace(/ \(.*\)$/, '')),
  gaps: [{ wording: normalizeStatusWording(EXPECTED_ARRIVAL), note: 'The arrival in the destination country forecast for the item: a planned step, not a scan, so it moves nothing.' }],
};
