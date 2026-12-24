import type { CarrierResult } from '../../core/result/index.js';
import { dateDhlRows } from '../gzyl/dhl-rows.js';
import { hualeiGofoFranceClock } from '../gzyl/europe-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import {
  edPostEnglish, edPostStage, isEdPostBrazilRow, isEdPostCopiedRow, isEdPostDhlGermanRow, isEdPostDhlRow, isEdPostNotice, jtBrazilCity,
  withoutGluedStatus,
} from './status.js';

export const PROVIDER = 'ED POST';
// The tracker the site's header links to; its tracking page reaches the same one through `/sz56t` on port 80.
export const ED_POST_ORIGIN = 'http://www.666post.com:8082';

const JT_BRAZIL_CLOCK: HualeiZoneClock = { zone: 'America/Sao_Paulo', basis: 'carrier' };

/**
 * A row's wording without the status the tracker glues to the rows it copies from the delivery carrier, and its place:
 * the record gives J&T Express Brazil's rows none, so theirs is the city they start with.
 */
export function splitEdPostRow(content: string, location: string): { content: string; location: string } {
  return { content: withoutGluedStatus(content), location: location.trim() ? location : jtBrazilCity(content) };
}

/**
 * The forwarder's own rows are on the platform's Beijing clock. The rows it copies from the delivery carrier, DHL's
 * and GOFO's, keep that carrier's wall clock: GOFO's label row reads exactly seven hours before the order's
 * registration, which is Amsterdam's clock for the same moment. J&T Express Brazil's are on Brasília's, which it keeps
 * across Brazil: on Beijing's its round would start at half past ten at night. GOFO France's, copied without their
 * towns, are on Paris's.
 */
export function edPostClock(row: HualeiRow, rows: readonly HualeiRow[] = []): 'platform' | 'wall' | HualeiZoneClock {
  if (isEdPostBrazilRow(row.content)) return JT_BRAZIL_CLOCK;
  return hualeiGofoFranceClock(row, rows) ?? (isEdPostCopiedRow(row.content) ? 'wall' : 'platform');
}

/**
 * ED POST's tenant of the Hualei platform. Its own numbers start `YD` and end `YQ`; the record's tracking number is
 * the delivery carrier's, GOFO's in the Netherlands and France or DHL's in Germany, without a channel name.
 */
export const ED_POST: HualeiTenant = {
  carrier: 'ed-post', provider: PROVIDER, origin: ED_POST_ORIGIN, stage: edPostStage, english: edPostEnglish,
  split: splitEdPostRow, clock: edPostClock, ownNumber: /^YD[A-Z]+\d+YQ$/, unlabelledPartners: ['gofo-nl', 'gofo-fr', 'dhl'],
  notice: (_code, wording) => isEdPostNotice(wording),
};

/** The result with the rows the tracker copies from DHL dated, each keeping its wall clock. */
export const dateEdPostDhlRows = (result: CarrierResult): CarrierResult =>
  dateDhlRows(result, { isRow: isEdPostDhlRow, isGermanRow: isEdPostDhlGermanRow });

/** The track interface's reply, or null when it holds no row for the number. */
export function parseEdPostTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, ED_POST, readAt);
  return result && dateEdPostDhlRows(result);
}

export const parseEdPostPage = (html: string, number: string, readAt?: number): CarrierResult =>
  dateEdPostDhlRows(parseHualeiPage(html, number, ED_POST, readAt));
