import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { benbenStage, isBenbenNotice } from './status.js';

export const PROVIDER = 'Benben';
export const BENBEN_ORIGIN = 'http://119.29.253.160:8082';

// A row of the US line naming the number the delivering carrier tracks.
const HAND_OFF = /^Last Mile Tracking Number:\s*([A-Z0-9]{6,40})$/i;

/**
 * Rows keep their wall clocks: the forwarder's own come from China and the destination, and the
 * delivering carrier's are copied on its facility's clock. The US line names SwiftX's number in a
 * row of its own, without naming SwiftX.
 */
export const BENBEN: HualeiTenant = { carrier: 'benben', provider: PROVIDER, origin: BENBEN_ORIGIN, stage: benbenStage, wallClocks: true,
  handOff: (content) => HAND_OFF.exec(content.trim())?.[1], unlabelledPartners: ['swiftx'],
  notice: (_code, wording) => isBenbenNotice(wording) };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseBenbenTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, BENBEN, readAt);
export const parseBenbenPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, BENBEN, readAt);
