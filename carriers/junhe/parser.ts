import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { isJunheNotice, junheEnglish, junheStage } from './status.js';

export const PROVIDER = 'Junhe';
/** The tracker the waybill box of gghjtd.com opens, on the site's own host. */
export const JUNHE_ORIGIN = 'http://www.gghjtd.com:8082';

/**
 * Junhe's (骏和国际) tenant of the Hualei platform. A record on its line to France keeps Junhe's number, `JHE`, ten
 * digits and `CN`, as the invoice number and Colissimo's as the tracking number, without a channel. Its rows come on
 * several clocks, which the record does not name, so every row keeps its wall clock.
 */
export const JUNHE: HualeiTenant = {
  carrier: 'junhe', provider: PROVIDER, origin: JUNHE_ORIGIN, stage: junheStage, english: junheEnglish,
  notice: isJunheNotice, wallClocks: true, ownNumber: /^JHE\d{10}CN$/, unlabelledPartners: ['la-poste'],
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseJunheTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, JUNHE, readAt);
