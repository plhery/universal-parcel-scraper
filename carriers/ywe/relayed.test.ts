import { describe, expect, it } from 'vitest';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as dhlink } from '../dhlink/status.js';
import { statusMap as fsqh } from '../fsqh/status.js';
import { statusMap as huayaExpress } from '../huaya-express/status.js';
import { statusMap as jcex } from '../jcex/status.js';
import { statusMap as jsExpress } from '../js-express/status.js';
import { statusMap as lmParcel } from '../lm-parcel/status.js';
import { statusMap as shouwu } from '../shouwu/status.js';
import { yweMappedStage } from './status.js';

/** The lines from China whose last leg in the United States can be YWE's, with the code their copies of its scans carry. */
const LINES: readonly (readonly [string, CarrierStatusMap, string | null])[] = [
  ['DHLink', dhlink, null], ['Foshan Qianhe', fsqh, null], ['Huaya Express', huayaExpress, null], ['JCEX', jcex, null],
  ['JS Express', jsExpress, null], ['LM Parcel', lmParcel, '1215'], ['Shouwu', shouwu, null],
];

describe("YWE's scans in another line's history", () => {
  it.each(LINES)('%s reads them as YWE\'s own map does', (_line, map, code) => {
    for (const [wording, stage] of [
      ['Container received', 'in_transit'],
      ['Parcel received by DFW01.', 'in_transit'],
      ['Parcel departed from Local Facility.', 'in_transit'],
      ['Parcel is out for delivery.', 'out_for_delivery'],
      ['Parcel delivery abnormal [Restricted Address].Parcel will be returned to the warehouse.', 'failed_attempt'],
      ['Parcel has been delivered.(Front door)', 'delivered'],
    ] as const) {
      expect(map.stage(code, normalizeStatusWording(wording)), wording).toBe(stage);
      expect(yweMappedStage(wording), wording).toBe(stage);
    }
    // YWE's acceptance is a hand-over of a parcel already on its way.
    expect(yweMappedStage('Parcel picked up by YWE.')).toBe('accepted');
    expect(map.stage(code, normalizeStatusWording('Parcel picked up by YWE.'))).toBe('in_transit');
  });
});
