import { hualeiBritishClock } from '../gzyl/europe-rows.js';
import { parseHualeiPage, type HualeiTenant } from '../gzyl/hualei.js';
import type { CarrierResult } from '../../core/result/index.js';
import { pwbStage } from './status.js';

export const PROVIDER = 'PWB';
export const PWB_ORIGIN = 'http://www.pwbpost.com:8082';
// Royal Mail's rows keep Royal Mail's clock; the line's own, in the United Kingdom too, are on the platform's.
export const PWB: HualeiTenant = {
  carrier: 'pwb', provider: PROVIDER, origin: PWB_ORIGIN, stage: pwbStage, clock: (row) => hualeiBritishClock(row) ?? 'platform',
};

export const parsePwbPage = (html: string, number: string, readAt?: number): CarrierResult => parseHualeiPage(html, number, PWB, readAt);
