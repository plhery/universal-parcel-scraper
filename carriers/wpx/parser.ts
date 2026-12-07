/**
 * WPX's tracker: its tenant (`01000`) of CXT Software's RapidShip portal, read by the shared parser in
 * [rapidship.ts](rapidship.ts) on WPX's clock.
 */
import type { CarrierResult } from '../../core/result/index.js';
import {
  normalizeRapidShipNumber, parseRapidShipReply, RAPIDSHIP_MAX_BYTES, RAPIDSHIP_PAGE_SIZE, rapidShipSearchWindow, rapidShipStatusMap,
} from './rapidship.js';

export const PROVIDER = 'WPX';
export const WPX_MAX_BYTES = RAPIDSHIP_MAX_BYTES;
export const PAGE_SIZE = RAPIDSHIP_PAGE_SIZE;
export const ZONE = 'America/Los_Angeles';

export const statusMap = rapidShipStatusMap;

/** A WPX number, upper case and without spaces. */
export const normalizeWpxNumber = (raw: string): string => normalizeRapidShipNumber(raw, PROVIDER);

/** The order dates a lookup searches: the last 60 days on WPX's clock, and tomorrow for a clock ahead of it. */
export const searchWindow = (now: Date) => rapidShipSearchWindow(now, ZONE);

/** The order's milestones newest first, staged by their wording, and its delivery estimate. */
export const parseWpxReply = (body: string, raw: string): CarrierResult => parseRapidShipReply(body, raw, PROVIDER);
