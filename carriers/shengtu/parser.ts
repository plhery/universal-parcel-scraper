import type { CarrierResult } from '../../core/result/index.js';
import { locatePlace } from '../../places/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { shengtuEnglish, shengtuStage } from './status.js';

export const PROVIDER = 'SHENGTU';
// The tracker the "华磊查询" (Hualei lookup) page of shengtu56.com links, by its address over plain HTTP.
export const SHENGTU_ORIGIN = 'http://106.55.154.6:8082';

// A row the line copies from abroad starts with the platform's Chinese kind, as "在途 - " (in transit), and can name
// its facility in brackets: "在途 - 【Leeds MC,GB】Shipment in transit. Thanks for your waiting.".
const KIND = /^\p{Script=Han}+\s*-\s*/u;
const BRACKET = /【([^【】]+)】/u;
const HAN = /\p{Script=Han}/u;

/**
 * A row's wording and place: a bracketed place in the text becomes the row's place ("Leeds MC, GB"), and the kind
 * before an English wording goes. A wording in Chinese keeps its kind, which the map reads with it.
 */
export function splitShengtuRow(content: string, location: string): { content: string; location: string } {
  const bracket = BRACKET.exec(content);
  const text = bracket ? content.slice(0, bracket.index) + content.slice(bracket.index + bracket[0].length) : content;
  const rest = text.replace(KIND, '');
  return { content: HAN.test(rest) ? text : rest, location: bracket ? bracket[1]!.trim().replace(/\s*,\s*/g, ', ') : location };
}

/**
 * The line's own rows carry a kind code, no place, or a place in China: they are on the platform's Beijing clock.
 * The rows it copies from the United Kingdom, under 伦敦 (London), keep their wall clock, which the tracker gives
 * without its zone.
 */
export function shengtuClock(row: HualeiRow): 'platform' | 'wall' {
  return row.code || !row.location.trim() || locatePlace(row.location)?.country === 'CN' ? 'platform' : 'wall';
}

/** SHENGTU's (深圳市嘉运晟途跨境供应链有限公司, JYST) tenant of the Hualei platform, on its line to the United Kingdom. */
export const SHENGTU: HualeiTenant = {
  carrier: 'shengtu', provider: PROVIDER, origin: SHENGTU_ORIGIN, stage: shengtuStage, english: shengtuEnglish,
  split: splitShengtuRow, clock: shengtuClock, ownNumber: /^ST\d{10}NB$/,
};

export const normalizeShengtuNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseShengtuTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SHENGTU, readAt);
export const parseShengtuPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SHENGTU, readAt);
