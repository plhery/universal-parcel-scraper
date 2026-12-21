import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * HYE's rows on the 跨境V5 tracker, in `normalizeStatusWording` form: its station's receipt as the page words it
 * (`PU`), its status rows in Chinese, and the rows of BUFFALO, the line it hands parcels for South Africa to, in
 * BUFFALO's words. BUFFALO's order and its warehouse's intake come days after HYE's receipt: the order is a late
 * registration, which the shared result reads as transit, and the intake is the hand-over, not the parcel's acceptance
 * that BUFFALO's own map reads it as.
 */
const WORDINGS: readonly (readonly [RegExp, Stage])[] = [
  [/^【[^】]{1,120}】已收到快件$/u, 'accepted'],
  // The operations centre processing the parcel and sending it out, then its arrival at the domestic terminal, its
  // hand-over in a batch to the line and the line's collection, the three in one minute.
  [/^操作中心(?:处理中|出库)$/u, 'in_transit'],
  [/^(?:到达国内航站楼|批量交付给运营商|由当地港口的本地运营商接送)$/u, 'in_transit'],
  [/^order confirmed$/u, 'registered'],
  [/^scanned in at buffalo china warehouse(?:: ?\[[^\]]{1,40}\])?$/u, 'in_transit'],
  [/^outbound from buffalo china warehouse$/u, 'in_transit'],
];

/** The stage HYE's map gives a row's wording, in `normalizeStatusWording` form; undefined for others. */
export function hyeMappedStage(wording: string): Stage | undefined {
  return WORDINGS.find(([pattern]) => pattern.test(wording))?.[1];
}

/** HYE's rows carry no code the reply keeps: the map reads their wording whole. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : hyeMappedStage(wording)),
  gaps: [],
  wholeWording: true,
};
