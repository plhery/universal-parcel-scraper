import type { CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { thhyEnglish, thhyStage } from './status.js';

export const PROVIDER = 'Tianhui Hengyuan';
export const THHY_ORIGIN = 'http://134.175.221.174:8082';

// A partner line's landing, the only row it writes at the destination's wall clock: on Beijing's, the flight landed
// five hours before it took off.
const LANDED = /^international flight has arrived$/i;
const thhyClock = (row: HualeiRow): 'platform' | 'wall' => (LANDED.test(row.content.trim()) ? 'wall' : 'platform');

export const THHY: HualeiTenant = {
  carrier: 'thhy', provider: PROVIDER, origin: THHY_ORIGIN, stage: thhyStage, english: thhyEnglish, clock: thhyClock,
  unlabelledPartners: ['speedx'],
};

export const normalizeThhyNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseThhyTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, THHY, readAt);
export const parseThhyPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, THHY, readAt);
