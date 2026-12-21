import type { CarrierResult } from '../../core/result/index.js';
import { dateHualeiGofoRows, isHualeiUsPartnerRow, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { isShengaoNotice, shengaoEnglish, shengaoStage } from './status.js';

export const PROVIDER = 'SHENGAO';
export const SHENGAO_ORIGIN = 'http://www.shengaoguojiwuliu.com:8082';

/**
 * A row's clock. SHENGAO's rows and the line's are on the platform's Beijing clock, and so are the rows the line
 * copies from a last-mile partner: the platform writes them hours after their clock, which on the destination's clock
 * would still be ahead of the writing. GOFO's rows in the United States, under a town and its state's code, keep GOFO's
 * wall clock, which `dateHualeiGofoRows` dates: read on Beijing's, a round that left its station in the afternoon would
 * deliver in the middle of the night. One the platform wrote less than twelve hours after its clock is on Beijing's.
 */
export function shengaoClock({ clock, content, location, written }: HualeiRow): 'platform' | 'wall' {
  return isHualeiUsPartnerRow(content, location) && !writtenBeforeUsScan(clock, written) ? 'wall' : 'platform';
}

/** SHENGAO's own tenant of the Hualei platform. */
export const SHENGAO: HualeiTenant = {
  carrier: 'shengao', provider: PROVIDER, origin: SHENGAO_ORIGIN, stage: shengaoStage, english: shengaoEnglish,
  clock: shengaoClock, notice: (_code, wording) => isShengaoNotice(wording),
};

/** The track interface's reply, or null when it holds no row for the number. */
export function parseShengaoTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, SHENGAO, readAt);
  return result && dateHualeiGofoRows(result);
}
export const parseShengaoPage = (html: string, number: string, readAt?: number): CarrierResult =>
  dateHualeiGofoRows(parseHualeiPage(html, number, SHENGAO, readAt));
