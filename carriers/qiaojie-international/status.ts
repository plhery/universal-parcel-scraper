import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Qiaojie's rows on the 跨境V5 tracker, in `normalizeStatusWording` form: its station's receipt as the page words it
 * (`PU`), its milestones in Chinese and the rows of the partner that delivers in the United States. The order comes
 * minutes after the receipt, a late registration.
 */
const WORDINGS: readonly (readonly [RegExp, Stage])[] = [
  [/^【[^】]{1,120}】已收到快件$/u, 'accepted'],
  [/^shipping order created\.$/u, 'registered'],
  // The operations centre, the terminal, the export release, the flight, the import release and the partner's
  // collection at the port and its hand-over in a batch.
  [/^操作中心(?:处理中|出库)$/u, 'in_transit'],
  [/^(?:到达国内航站楼|航司处理中|出发港 - 出发|目的地 - 到达)$/u, 'in_transit'],
  [/^(?:出口报关已放行|进口清关已放行)$/u, 'in_transit'],
  [/^(?:由当地港口的本地运营商接送|批量交付给运营商)$/u, 'in_transit'],
  // The partner's trucks and facilities: "Loaded onto a vehicle" comes before its facility takes the parcel in.
  [/^loaded onto a vehicle$/u, 'in_transit'],
  [/^parcel received by (?:(?:destination |transit )?facility|[a-z]{2,6}\d{1,3})\.$/u, 'in_transit'],
  [/^parcel departed from (?:transit )?facility\.$/u, 'in_transit'],
  [/^parcel is out for delivery\.$/u, 'out_for_delivery'],
  // With where it was left: "Parcel has been delivered.(Other secured locations)".
  [/^parcel has been delivered\.(?: ?\([^()]{1,60}\))?$/u, 'delivered'],
];

/** The stage Qiaojie's map gives a row's wording, in `normalizeStatusWording` form; undefined for others. */
export function qiaojieMappedStage(wording: string): Stage | undefined {
  return WORDINGS.find(([pattern]) => pattern.test(wording))?.[1];
}

/** The reply's codes are not kept: the map reads the rows' wording whole. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : qiaojieMappedStage(wording)),
  gaps: [],
  wholeWording: true,
};
