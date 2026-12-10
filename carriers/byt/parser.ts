import { detectCarrierMatch } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { bytStage } from './status.js';

export const PROVIDER = 'BYT';
// The tracker's HTTPS host; `byt56.com.cn:8082` serves the same tracker over plain HTTP.
export const BYT_ORIGIN = 'https://tms.byt56.com.cn';

// A copy BYT writes after some wordings, most often the English again: "The flight has landed(中文:The flight has landed)".
const CHINESE_COPY = /^([\s\S]*?)\s*[(（]中文[:：]([\s\S]*?)[)）]\s*$/;
// Or the same wording again in parentheses: "Arrived at airport,waitting for departure(Arrived at airport,waitting for departure)".
const REPEATED = /^([\s\S]+?)\s*[(（]\1[)）]\s*$/;
// What the warehouse rows give for a place.
const NO_PLACE = /^the carrier$/i;
// The last-mile carrier's number, after the warehouse changes it: "…, the new tracking number is GFUS…".
const HAND_OFF = /\bthe new tracking number is ([A-Z0-9]{6,40})(?![A-Za-z0-9])/i;
// Or the number alone as a row's whole wording, written when the warehouse labels the parcel for the last mile.
const WAYBILL_ROW = /^\s*([A-Z]{2,4}\d{10,30})\s*$/;

/** A row's wording without its Chinese copy, unless the copy is all there is, and its place without the warehouse's placeholder. */
export function splitBytRow(content: string, location: string): { content: string; location: string } {
  const copy = CHINESE_COPY.exec(content);
  const wording = copy ? copy[1]!.trim() || copy[2]!.trim() : content;
  return { content: REPEATED.exec(wording)?.[1]!.trim() ?? wording, location: NO_PLACE.test(location.trim()) ? '' : location };
}

/**
 * The number a row hands the parcel on under: the one the warehouse says is the new tracking
 * number, or a row that is a waybill alone when a partner's own high-confidence rule claims it,
 * since nothing else in such a row says whose number it is.
 */
function handOff(content: string): string | undefined {
  const named = HAND_OFF.exec(content)?.[1];
  if (named) return named;
  const waybill = WAYBILL_ROW.exec(content)?.[1];
  const detected = waybill ? detectCarrierMatch(waybill) : undefined;
  return detected?.confidence === 'high' && BYT.unlabelledPartners!.includes(detected.carrier) ? waybill : undefined;
}

export const BYT: HualeiTenant = {
  carrier: 'byt', provider: PROVIDER, origin: BYT_ORIGIN, stage: bytStage, split: splitBytRow, handOff, unlabelledPartners: ['gofo'],
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseBytTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, BYT, readAt);
export const parseBytPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, BYT, readAt);
