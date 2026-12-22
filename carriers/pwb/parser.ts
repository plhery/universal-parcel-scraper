import { dateHualeiDpdRows, hualeiBritishClock, isHualeiDpdScan } from '../gzyl/europe-rows.js';
import { parseHualeiPage, type HualeiTenant } from '../gzyl/hualei.js';
import type { CarrierResult } from '../../core/result/index.js';
import { pwbStage } from './status.js';

export const PROVIDER = 'PWB';
export const PWB_ORIGIN = 'http://www.pwbpost.com:8082';
// Royal Mail's rows keep Royal Mail's clock and DPD's, from its hand-over on, the destination's (`dateHualeiDpdRows`); the line's
// own, in the United Kingdom too, are on the platform's.
export const PWB: HualeiTenant = {
  carrier: 'pwb', provider: PROVIDER, origin: PWB_ORIGIN, stage: pwbStage,
  clock: (row, rows) => hualeiBritishClock(row) ?? (isHualeiDpdScan(row, rows) ? 'wall' : 'platform'),
};

export const parsePwbPage = (html: string, number: string, readAt?: number): CarrierResult => dateHualeiDpdRows(parseHualeiPage(html, number, PWB, readAt));
