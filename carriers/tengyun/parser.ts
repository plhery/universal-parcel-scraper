import type { CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { isTengyunNotice, tengyunEnglish, tengyunStage } from './status.js';

export const PROVIDER = 'Tengyun International';
// The server Tengyun's domains point at. The tracker answers by its address: the host name its site's form posted to
// gets DNSPod's block page.
export const TENGYUN_ORIGIN = 'http://152.136.18.179:8082';

const HAN = /\p{Script=Han}/u;

/**
 * The line's own rows carry a kind code, or no place as the platform's order row: they are on the platform's
 * Beijing clock. The rows it copies from FedEx, at a place in China, Korea, Japan or the United States, keep
 * their wall clock, which the tracker gives without its zone.
 */
export function tengyunClock(row: HualeiRow): 'platform' | 'wall' {
  return row.code || !row.location.trim() ? 'platform' : 'wall';
}

/**
 * The tracker copies each FedEx scan twice, in English and in Chinese, at the same clock and place: the Chinese
 * row repeats the English one when the map gives it that English, or when the map does not know it.
 */
export function repeatsTengyunRow(wording: string, other: string): boolean {
  if (!HAN.test(wording) || HAN.test(other)) return false;
  const chinese = normalizeStatusWording(wording);
  const english = tengyunEnglish(null, chinese);
  return english === undefined ? tengyunStage(null, chinese) === undefined : normalizeStatusWording(english) === normalizeStatusWording(other);
}

/**
 * Tengyun's (许昌腾云供应链服务有限公司) tenant of the Hualei platform. Its line to the United States hands the
 * parcel to FedEx in China: the record's tracking number becomes FedEx's, its product names FedEx, and
 * Tengyun's own number stays in the invoice field.
 */
export const TENGYUN: HualeiTenant = {
  carrier: 'tengyun', provider: PROVIDER, origin: TENGYUN_ORIGIN, stage: tengyunStage, english: tengyunEnglish,
  clock: tengyunClock, repeats: repeatsTengyunRow, notice: (_code, wording) => isTengyunNotice(wording),
  ownNumber: /^XCTY\d{10}$/, productPartners: [[/\bFEDEX\b/i, 'fedex']],
};

export const normalizeTengyunNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseTengyunTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, TENGYUN, readAt);
export const parseTengyunPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, TENGYUN, readAt);
