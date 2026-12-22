import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { benbenStage, isBenbenNotice } from './status.js';

export const PROVIDER = 'Benben';
export const BENBEN_ORIGIN = 'http://119.29.253.160:8082';

// A row of the US line naming the number the delivering carrier tracks.
const HAND_OFF = /^Last Mile Tracking Number:\s*([A-Z0-9]{6,40})$/i;

// SwiftX's label, made as the warehouse takes the parcel in: its clock reads fifteen hours before the receipt's, in winter too.
const LABEL = /^Shipping Label Created$/i;

/**
 * The forwarder's rows are on the platform's Beijing clock, abroad too, where they name the country alone ("US"): it has written
 * the landing within the hour of its clock. SwiftX's scans name its site ("US, SAMPLETOWN, ORD HUB") and are on that
 * site's clock, and its label is on -07:00. The US line names SwiftX's number in a row of its own, without naming SwiftX.
 */
export const BENBEN: HualeiTenant = { carrier: 'benben', provider: PROVIDER, origin: BENBEN_ORIGIN, stage: benbenStage,
  clock: ({ content, location }) => (LABEL.test(content.trim()) ? { offset: '-07:00' } : location.includes(',') ? 'wall' : 'platform'),
  handOff: (content) => HAND_OFF.exec(content.trim())?.[1], unlabelledPartners: ['swiftx'],
  notice: (_code, wording) => isBenbenNotice(wording) };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseBenbenTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, BENBEN, readAt);
export const parseBenbenPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, BENBEN, readAt);
