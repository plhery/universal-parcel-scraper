/**
 * What the lookups of EWE and HOMEXPRESS share. One delivery system feeds
 * both, so its scans read alike: the request, the fields' bounds, the wording
 * without the driver's name, the driver, and the history's order.
 */
import { ChallengeError, NoHistoryError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';

// A long history is a few kilobytes.
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|AwsWafIntegration|awswaf\.com|captcha/i;

function json(body: string, provider: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`, { cause });
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`, { cause });
  }
}

/**
 * A GET of a JSON lookup that answers an unknown number in a 200 reply. A 403
 * is a refusal; a 404 or a redirect is a moved route.
 */
export async function getJson(url: string, provider: string, signal: AbortSignal, timeoutMs: number,
  options: { fetcher?: typeof fetch; userAgent?: string } = {}): Promise<unknown> {
  const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
    Accept: 'application/json', 'User-Agent': userAgentOf(options.userAgent),
  } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES,
    redirect: 'manual', fetcher: options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
  if (response.status === 403) throw new ChallengeError(provider, `${provider} refused the lookup`, { status: 403 });
  if (REDIRECTS.includes(response.status) || response.status === 404 || response.status === 410) {
    throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
  }
  return json(decodeText(bytes), provider);
}

/** An optional text field; anything but a string is a changed reply. */
export function textField(provider: string, row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(provider, `${provider} returned an invalid ${key}`);
  return clean(value, maxLength);
}

// The driver's name after "driver", as in "Our driver Sample will deliver your parcel to you".
const DRIVER = /\b(drivers?)\s+(?!will\b|is\b|has\b)[^.,;!?]*?(?=\s+(?:will|is|has)\b|[.,;!?]|$)/gi;
// A run of nine or more digits, with spaces, brackets, dots or hyphens
// between them, as phone numbers are written; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;

/** A scan's wording without the driver's name or a phone number. */
export function scanWording(raw: string): string {
  return clean(raw.replace(DRIVER, '$1').replace(PHONE, '')).replace(/\s+([,;:.])/g, '$1');
}

// One driver after the word: "Our driver Sample will deliver your parcel to you", "Delivered by driver Sample Person."
const NAMED_DRIVER = /\bdriver\s+(?!will\b|is\b|has\b)(\p{L}[^.,;!?]{0,60}?)(?=\s+(?:will|is|has)\b|[.,;!?]|$)/iu;

/** Newest first; scans on one clock keep their order, read in the direction the reply lists them. */
export function newestFirst(events: readonly CarrierEvent[], clock: (event: CarrierEvent) => number): CarrierEvent[] {
  const listed = [...events];
  if (listsNewestFirst(listed) === false) listed.reverse();
  return listed.map((event) => ({ event, key: clock(event) }))
    .sort((a, b) => b.key - a.key)
    .map(({ event }) => event);
}

/**
 * The result of a history, newest scan first. `sentences` holds each scan's message as the reply gives it, which names
 * the driver, or the courier, the signer and the station of a parcel delivered in China.
 */
export function summarize(events: readonly CarrierEvent[], provider: string, sentences: ReadonlyMap<CarrierEvent, string>): CarrierResult {
  if (!events.length) throw new NoHistoryError(provider);
  const newest = events[0]!;
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const driver = events.map((event) => NAMED_DRIVER.exec(sentences.get(event) ?? '')?.[1]).find(Boolean);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: typeof newest.time === 'string' ? newest.time : null,
    ...(typeof newest.local_time === 'string' ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(driver ? { courier_name: driver } : {}),
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/** A reply's list of scans; none is an empty list. */
export function scanRows(value: unknown, provider: string): unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new SchemaError(provider, `${provider} returned invalid scans`);
  if (value.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);
  return value;
}
