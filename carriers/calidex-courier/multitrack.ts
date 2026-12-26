/**
 * The guest tracker of TrackingPremium's multitrack, cloud software for courier, mailbox and
 * forwarding firms that gives each firm its own host, `<tenant>.multitrack.trackingpremium.us`.
 * The firm's tracking page, `/tracking/tracking`, asks
 * `GET /tracking/search?type=1&number=<guide>&user=0&recibo=0&guia=0&consol=0` on the same host,
 * without a session, and the host answers in JSON: the guide's movements, the guide
 * number again and, for a guide it holds nothing for, one empty reference named after the search
 * in the host's language. The firm names its own movements, so each tenant brings the stages of
 * the wordings seen on its tracker.
 *
 * The host's firewall answers HTTP 406 to a client that names itself, and HTTP 500 to some, so the
 * request carries a browser's User-Agent. While the platform has its page ask for a reCAPTCHA
 * checkbox, the host refuses a search without its token with HTTP 400 `recaptcha_failed`.
 */
import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, UpstreamHttpError,
} from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { decodeText, fetchBounded } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

export interface MultitrackTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The firm's name in messages, when it is not the provider's. */
  readonly name?: string;
  /** The firm's host on the platform, as `calidex.multitrack.trackingpremium.us`. */
  readonly host: string;
  /** The stage of a movement wording seen on this firm's tracker, when one is known. */
  readonly stage?: (wording: string) => Stage | undefined;
}

export interface MultitrackOptions { fetcher?: typeof fetch }

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const DEFAULT_BUDGET_MS = 15_000;
const MAX_BYTES = 800_000;
// The firm's guide numbers: letters, digits and dashes.
const NUMBER = /^[A-Z0-9-]{4,40}$/;
// The host's reply to a search sent without the page's reCAPTCHA token.
const RECAPTCHA_REFUSAL = /"error"\s*:\s*"recaptcha_failed"/;
// "01/20/2026 07:05:23": the clock of the office that wrote the movement, month first.
const CLOCK = /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/;
// A firewall's, CDN's or bot check's page in place of the tracker's JSON.
const BLOCKED = /<title>\s*(?:Access Denied|Just a moment|Security Check|Not Acceptable|406 Not Acceptable|403 Forbidden)|cf-chl|_Incapsula_Resource|Mod_Security/i;

const nameOf = (tenant: MultitrackTenant) => tenant.name ?? tenant.provider;

/** A guide number for a multitrack tracker, without spaces and in capitals, as the page sends it. */
export function normalizeMultitrackNumber(raw: string, tenant: MultitrackTenant): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.provider, `Enter a ${nameOf(tenant)} guide number`);
  return number;
}

/** The firm's tracking page, which makes the search. */
export function multitrackPageUrl(tenant: MultitrackTenant): string {
  return `https://${tenant.host}/tracking/tracking`;
}

/** The Guía search the tracking page's script makes for one guide number. */
export function multitrackSearchUrl(number: string, tenant: MultitrackTenant): string {
  const query = new URLSearchParams({ type: '1', number, user: '0', recibo: '0', guia: '0', consol: '0' });
  return `https://${tenant.host}/tracking/search?${query}`;
}

// The search's name in the empty reference: "Guía" on a host in Spanish, "Shipment" on one in English.
const EMPTY_REFERENCE_LABELS: ReadonlySet<unknown> = new Set(['Guía', 'Shipment']);

/**
 * Whether a reply is the tracker's answer for a guide it holds nothing for, and only that:
 * `[[],[{"type":"Guía","view":false,"number":""}],1,[],[],[]]`, or the same with "Shipment" on a
 * host in English.
 */
export function isMultitrackNotFound(reply: unknown): boolean {
  if (!Array.isArray(reply) || reply.length !== 6 || reply[2] !== 1) return false;
  const [rows, references, , items, images, details] = reply as unknown[];
  const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
  if (!empty(rows) || !empty(items) || !empty(images) || !empty(details) || !Array.isArray(references) || references.length !== 1) return false;
  const reference: unknown = references[0];
  return isRecord(reference) && Object.keys(reference).length === 3 && EMPTY_REFERENCE_LABELS.has(reference.type)
    && reference.number === '' && reference.view === false;
}

/**
 * The reply of `/tracking/search?type=1`: the movement table, each row with a month-first clock,
 * the firm's wording and a place; then the guide's reference, which repeats the guide number. The
 * comments, package units, items, images and other details beside them are never read.
 */
export function parseMultitrack(raw: string, number: string, tenant: MultitrackTenant): CarrierResult {
  const { provider } = tenant;
  const name = nameOf(tenant);
  if (BLOCKED.test(raw.slice(0, 64_000))) throw new ChallengeError(provider, `${name} requires verification`);
  let reply: unknown;
  try {
    reply = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (cause) {
    throw new SchemaError(provider, `${name} did not return tracking JSON`, { cause });
  }
  if (isMultitrackNotFound(reply)) throw new NotFoundError(provider);
  if (!Array.isArray(reply) || reply[2] !== 1) throw new SchemaError(provider, `${name} did not return a guide search`);
  const rows: unknown = reply[0];
  const references: unknown = reply[1];
  if (!Array.isArray(rows) || !Array.isArray(references)) throw new SchemaError(provider, `${name} omitted the guide result`);
  const reference: unknown = references[0];
  if (references.length !== 1 || !isRecord(reference) || typeof reference.number !== 'string') {
    throw new SchemaError(provider, `${name} omitted the guide identity`);
  }
  if (reference.number.replace(/\s+/g, '').toUpperCase() !== number) {
    throw new IndeterminateError(provider, `${name} answered for a different guide`);
  }
  const events = rows.map((row: unknown) => {
    if (!isRecord(row) || typeof row.date !== 'string' || typeof row.name !== 'string' || !row.name.trim() || !CLOCK.test(row.date)) {
      throw new SchemaError(provider, `${name} returned a malformed movement`);
    }
    const time = DateTime.fromFormat(row.date, 'MM/dd/yyyy HH:mm:ss', { zone: 'utc' }).toISO({
      includeOffset: false, suppressMilliseconds: true,
    });
    if (!time) throw new SchemaError(provider, `${name} returned an invalid movement date`);
    const description = row.name.trim();
    const location = typeof row.place === 'string' ? row.place.trim() : '';
    const stage = tenant.stage?.(description);
    return {
      local_time: time, description,
      ...(location && { location }),
      ...(stage && { stage, stage_source: 'carrier_map' }),
    };
  }).sort((left, right) => right.local_time.localeCompare(left.local_time));

  const latest = events[0];
  if (!latest) throw new IndeterminateError(provider, `${name} listed the guide without dated movements`, { reason: 'listed' });
  return {
    status: latest.stage ? languageStageStatus(latest.stage) : 'unknown',
    ...(latest.stage && { current_stage: latest.stage, current_stage_source: 'carrier_map' }),
    last_status_text: latest.description,
    last_update_local: latest.local_time,
    events,
  };
}

/** One Guía search on the firm's host, as its tracking page makes it. */
export async function readMultitrack(number: string, tenant: MultitrackTenant, options: MultitrackOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  const { bytes, response } = await fetchBounded(multitrackSearchUrl(number, tenant), {
    headers: {
      Accept: 'application/json', Referer: multitrackPageUrl(tenant), 'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': BROWSER_USER_AGENT,
    }, signal,
  }, { provider, fetcher: options.fetcher, timeoutMs, maxBytes: MAX_BYTES, allowHttpStatuses: [400, 403, 406] });
  // The firewall refuses with 406 a client it does not take for a browser: a refusal, never a missing guide.
  if (response.status === 403 || response.status === 406) {
    throw new ChallengeError(provider, `${nameOf(tenant)} refused the guide search`, { status: response.status });
  }
  if (response.status === 400) {
    // A search without the page's reCAPTCHA token: the check refused, not the guide.
    if (RECAPTCHA_REFUSAL.test(decodeText(bytes).slice(0, 2_000))) {
      throw new ChallengeError(provider, `${nameOf(tenant)} asks for a reCAPTCHA check before the guide search`, { status: 400 });
    }
    throw new UpstreamHttpError(provider, 400);
  }
  return parseMultitrack(decodeText(bytes), number, tenant);
}

/**
 * The adapter of a firm that tracks its guides on its own multitrack host. No recognition: no
 * detection rule offers these firms for their guides, so preflight never asks them.
 */
export const multitrackAdapter = (tenant: MultitrackTenant): AdapterFactory => (environment) => ({
  id: tenant.carrier,
  recordsSteps: true,
  steps: ['direct'],
  async track(input, context: TrackingContext = {}) {
    const number = normalizeMultitrackNumber(input.number, tenant);
    return runSteps({
      carrier: tenant.carrier, recorder: environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS,
    }, [{
      id: 'direct',
      run: ({ signal, remainingMs }) => readMultitrack(number, tenant, { fetcher: environment.fetcher }, signal, remainingMs),
    }]);
  },
});
