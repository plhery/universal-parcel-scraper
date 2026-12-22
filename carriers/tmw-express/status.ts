import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The steps TMW Express's staff enter, by their number, with the wordings its tracker's script or its replies
 * give each: the label made, collected from a drop-off point, weighed and stored, sorted and waiting for the
 * airport, collected at Perth Airport for customs, moved within Australia or flown out, on a connecting flight,
 * in a Chinese customs warehouse under clearance, through the document check and on to the X-ray and tally, then
 * waiting for the Chinese courier that delivers. The tracker hides steps 0 and 2. The first step, the
 * recipient's identity card received, has no number.
 */
const STEPS: ReadonlyMap<string, { wordings: readonly string[]; stage: Stage }> = new Map([
  ['', { wordings: ['收件人身份证已上传'], stage: 'registered' }],
  ['238', { wordings: ['电子单信息已生成'], stage: 'registered' }],
  ['1', { wordings: ['包裹已从代收点揽收,发往仓库'], stage: 'accepted' }],
  ['3', { wordings: ['重量检验完毕,包裹已入库,等待分拣'], stage: 'accepted' }],
  ['4', { wordings: ['包裏分拣完毕，等待机场揽收', '包裹分拣完毕，等待机场揽收'], stage: 'accepted' }],
  ['6', { wordings: ['珀斯机场海关揽收'], stage: 'in_transit' }],
  ['7', { wordings: ['澳洲境内中转', '航班起飞，前往中国'], stage: 'in_transit' }],
  ['8', { wordings: ['航班中转'], stage: 'in_transit' }],
  ['10', { wordings: ['已抵达中国海关监管仓库，清关中'], stage: 'customs' }],
  ['11', { wordings: ['已抵达中国海关监管仓库，清关中'], stage: 'customs' }],
  ['12', { wordings: ['中国海关审完单，过机理货中'], stage: 'customs' }],
  ['99', { wordings: ['等待国内派送'], stage: 'in_transit' }],
] as const);

/** The stage of a step by its number, whatever wording the reply gives it; without a number, by its wording. */
export function tmwStepStage(code: string | null, wording?: string | null): Stage | undefined {
  const step = STEPS.get(code ?? '');
  return code || step?.wordings.includes(wording ?? '') ? step?.stage : undefined;
}

/** The wordings a step has. */
export function tmwStepWordings(code: string | null): readonly string[] {
  return STEPS.get(code ?? '')?.wordings ?? [];
}

/** A Chinese courier's row, which has no code: the shared wording rules, else nothing. */
export function tmwRecordStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: tmwStepStage, gaps: [] };
