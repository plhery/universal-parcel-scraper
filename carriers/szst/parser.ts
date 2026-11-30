import type { CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { szstEnglish, szstStage } from './status.js';

export const PROVIDER = 'SZST';
// The tracker the "轨迹查询" (tracking) link of szstqy.cn opens, by its address over plain HTTP.
export const SZST_ORIGIN = 'http://111.230.100.99:8082';

// The tracker writes most of the line's partner's rows twice: once as written, once after the partner's kind of
// event, as "InTransit,  Parcel departure in Shenzhen Sorting Centre." or "Delivered The shipment has been
// successfully delivered". A kind in two words goes before a comma or a space; one in a word, before a space and a
// capital, so that a wording that starts with it ("Delivered, …") stays whole.
const EVENT_KIND = /^(?:(?:DataReceived|InfoReceived|InTransit|PickedUp|OutForDelivery|DeliveryTried|DeliveryReady|DeliveryFailed|AvailableForPickup)(?:\s*,\s*|\s+)|(?:Delivered|Exception|Returned)\s+(?=[A-Z]))(?=\S)/;
// The place the partner gives the line-haul's rows: its role, not a place.
const ROLE = /^linehaul agent$/i;

/** A row's wording without the partner's kind of event, and its place without the line-haul's role. */
export function splitSzstRow(content: string, location: string): { content: string; location: string } {
  return { content: content.trim().replace(EVENT_KIND, ''), location: ROLE.test(location.trim()) ? '' : location };
}

/**
 * The same scan written twice can differ by a comma: "Parcel is leaving Airport, Parcel Leaving Port" and "Parcel is
 * leaving Airport Parcel Leaving Port", at the same clock and place.
 */
export function repeatsSzstRow(wording: string, other: string): boolean {
  const bare = (value: string) => value.replace(/\s*,\s*/g, ' ').toLowerCase();
  return wording !== other && bare(wording) === bare(other);
}

/**
 * SZST's (深圳市四正顺途国际物流有限公司) tenant of the Hualei platform, on its line to Germany with DHL. Every row,
 * DHL's copies too, is on the platform's Beijing clock: the platform wrote DHL's scans hours before their clocks
 * would come round in Germany.
 */
export const SZST: HualeiTenant = {
  carrier: 'szst', provider: PROVIDER, origin: SZST_ORIGIN, stage: szstStage, english: szstEnglish,
  split: splitSzstRow, repeats: repeatsSzstRow, ownNumber: /^SZST\d{10}CN$/,
};

export const normalizeSzstNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseSzstTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SZST, readAt);
export const parseSzstPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SZST, readAt);
