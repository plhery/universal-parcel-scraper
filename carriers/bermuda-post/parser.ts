import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { bermudaPostStage, statusMap } from './status.js';

export const PROVIDER = 'Bermuda Post Office';
// The page is about 42 kB, most of it the site's chrome; a scan adds about 1.5 kB.
export const BERMUDA_POST_MAX_BYTES = 2 * 1024 * 1024;
/** The track-your-item page; its form sends the item code as `trackNumber`. */
export const BERMUDA_POST_TRACK = 'https://www.bermudapost.bm/track-your-item/';

const MAX_SCANS = 300;
const NO_RESULTS = 'No results found';
// "27 August 2019 01:57 AM": IPS's local clock of the scanning office.
const CLOCK = /^\d{1,2} [A-Z][a-z]+ \d{4} \d{1,2}:\d{2} [AP]M$/;
// A firewall's, CDN's or bot check's page in place of the tracker's, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Request Rejected|Access Denied|Attention Required|Just a moment|Web Page Blocked|Bot Verification)|requested URL was rejected|_cf_chl_opt|cf-turnstile|g-recaptcha|hcaptcha|sgcaptcha/i;

/**
 * The tracker looks up UPU S10 item codes in IPS: Bermuda's own and those of the posts that send
 * mail to Bermuda. The code needs a valid check digit.
 */
export function normalizeBermudaPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Bermuda Post Office tracks S10 item codes');
}

/** The page the Track your item form opens for one item. */
export function bermudaPostItemUrl(number: string): string {
  return `${BERMUDA_POST_TRACK}?${new URLSearchParams({ trackNumber: number })}`;
}

/** A page without what the tracker's has: a block page, else a changed page. */
function unexpected(html: string, message: string): never {
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Bermuda Post Office answered with a block page');
  throw new SchemaError(PROVIDER, message);
}

/** A scan's wall clock, calendar-checked; the page names no zone. */
function wallClock(text: string): { local_time: string; key: number } {
  const parsed = CLOCK.test(text) ? DateTime.fromFormat(text, 'd MMMM yyyy h:mm a', { locale: 'en-US', zone: 'UTC' }) : null;
  if (!parsed?.isValid || parsed.year < 2000) throw new SchemaError(PROVIDER, 'Bermuda Post Office returned an invalid scan time');
  return { local_time: parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss"), key: parsed.toMillis() };
}

interface Scan { event: CarrierEvent; key: number; index: number }

/**
 * The track-your-item page for one item: the code, the newest event's name as its status, then
 * each scan's local clock, IPS event name and office, newest first. A code the tracker holds
 * nothing for gets "No results found" under the same code, which is not found. The next office
 * under each scan, a plan rather than a scan, is not read.
 */
export function parseBermudaPost(html: string, rawNumber: string): CarrierResult {
  const number = normalizeBermudaPostNumber(rawNumber);
  if (typeof html !== 'string' || !html) throw new SchemaError(PROVIDER, 'Bermuda Post Office returned an empty page');
  const $ = load(html);
  const heading = $('.track-and-trace-number-style');
  if (heading.length !== 1) unexpected(html, 'Bermuda Post Office returned a page without the item');
  if (normalizeTrackingNumber(clean(heading.text(), 80)) !== number) {
    throw new SchemaError(PROVIDER, 'Bermuda Post Office answered for a different item');
  }
  const rows = $('ul.test123 > li');
  const message = clean($('.track-and-trace-message').text(), 120);
  if (!rows.length) {
    if (message === NO_RESULTS) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Bermuda Post Office returned an item without scans');
  }
  if (message) throw new SchemaError(PROVIDER, 'Bermuda Post Office returned scans with a notice');
  if (rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Bermuda Post Office returned an oversized history');

  const seen = new Set<string>();
  const scans: Scan[] = [];
  rows.each((index, row) => {
    const parts = $(row).find('> div > span');
    if (parts.length !== 3) throw new SchemaError(PROVIDER, 'Bermuda Post Office returned an invalid scan');
    const description = clean(parts.eq(1).text(), 200);
    if (!description) throw new SchemaError(PROVIDER, 'Bermuda Post Office returned a scan without wording');
    const { key, local_time } = wallClock(clean(parts.eq(0).text(), 40));
    const location = clean(parts.eq(2).text(), 120);
    const staged = bermudaPostStage(description);
    const event: CarrierEvent = {
      local_time,
      ...(location ? { location } : {}),
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    // A scan the page lists twice is kept once.
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    scans.push({ event, key, index });
  });
  // Newest first, as the page lists them; scans at the same clock keep the page's order.
  scans.sort((left, right) => right.key - left.key || left.index - right.index);
  const events = scans.map(({ event }) => event);
  const latest = events[0]!;
  const current = leadingScan(events, statusMap);
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
