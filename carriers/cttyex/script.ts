import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withoutEvents } from '../../core/result/due.js';
import { onlyPlanned, withoutPlanned } from '../../core/result/written.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';

/**
 * The carriers whose tracker is CTTYEX's system. It writes a parcel's history from one script and shows each step when its
 * time comes: the same steps in the same order whatever the country, no delivering carrier and no number of one, the
 * flight never at the time of another parcel's, the steps abroad spread evenly over day and night, and the delivery in
 * China's daytime, which is the night of the parcels' towns. Only the order's registration stands for something that
 * happened. A provider that relays their rows relays the script (`withoutScriptCopies`).
 */
export const TRACKING_BY_NOS_SCRIPTS: ReadonlySet<string> = new Set(['cttyex', 'linhan', 'zecheng', 'dongdu', 'liuchen', 'jifan',
  'jiayang', 'chuanshanjia', 'hanbang', 'yuanzk', 'lianhang', 'shengyu', 'huiyangda', 'cce-express']);

/** Whether a row is a step of the script after the order's registration: one the tracker's own wordings name. */
const scripted = (event: CarrierEvent): boolean => event.stage_source === 'carrier_map' && event.stage !== 'registered';

/**
 * An answer of a tracker of this system without the script's steps, which stay as `planned_events` however long ago their
 * times passed. A row in words the script does not use stays a scan. The summary over the rows repeats the script's
 * last step, so the parcel's stage is that of its last scan.
 */
export function withoutScript(answer: CarrierResult, provider: string): CarrierResult {
  const { ahead } = withoutPlanned(answer.events ?? [], scripted);
  if (!ahead) return answer;
  const kept = withoutEvents(answer, scripted);
  if (!kept) throw onlyPlanned(provider, `${provider} lists only the steps of its script`, ahead);
  const staged = kept.events!.find((event) => event.stage);
  const left: CarrierResult = { ...kept, status: staged ? languageStageStatus(staged.stage as Stage) : 'unknown', ...ahead };
  delete left.current_stage;
  delete left.current_stage_source;
  return staged ? { ...left, current_stage: staged.stage, current_stage_source: staged.stage_source } : left;
}
