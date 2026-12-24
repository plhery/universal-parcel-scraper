/**
 * The lookup the tracking pages of J&T's Australian, German and UK networks
 * make on J&T's "official" platform: the same signed request, app id, key and
 * reply, on each network's host. Each network passes its address, country
 * header, waybill layout and status map; `j-and-t-de` and `j-and-t-uk` share
 * this module with `j-and-t-au`.
 */
import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, cleanScalar, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import type { CarrierId } from '../../generated/catalog.js';
import { jAndTCourier, jAndTReceiver, jAndTRecipient, jAndTShown, jAndTWording } from './wording.js';

export { jAndTCourier, jAndTReceiver, jAndTRecipient, jAndTShown, jAndTWording };

export interface JAndTNetwork {
  readonly id: CarrierId;
  readonly provider: string;
  /** The lookup the network's tracking page makes for the waybills typed in. */
  readonly api: string;
  /** The header naming the network's country, as its page sends it. */
  readonly country: Readonly<Record<string, string>>;
  /** The waybill the network prints, in upper case. */
  readonly number: RegExp;
  /** What a waybill of the network is, for a number that is not one. */
  readonly layout: string;
  /** The network's own cleaning of a scan's sentence, before the shared one. */
  readonly wording?: (sentence: string) => string;
  /** The network's own reading of a scan, in place of `readScan`: null for one that says nothing. */
  readonly scan?: (row: Record<string, unknown>) => JAndTScan | null;
  readonly stage: (wording: string, label?: string) => ClassifiedWording | null;
  /** Where a delivery's sentence says the parcel was left, as the network writes it; empty when it does not say. */
  readonly note?: (sentence: string) => string;
  /** Whether a scan's sentence starts the parcel's way back to its sender. */
  readonly startsReturn?: (wording: string) => boolean;
}

/** What one scan says: the words a reader sees, those that stage it, whom it names, its place and the label it is listed under. */
export interface JAndTScan {
  readonly description: string;
  readonly wording: string;
  readonly receiver: string;
  readonly recipient: string;
  readonly courier?: { readonly name: string; readonly phone: string };
  readonly note?: string;
  readonly location?: string;
  readonly label?: string;
}

/** What a waybill of a network is, and the name its errors carry. */
export type JAndTWaybills = Pick<JAndTNetwork, 'provider' | 'number' | 'layout'>;

/** The app id and signing key the sites' scripts give every visitor; the pages send the key along as a header too. */
export const J_AND_T_APP_ID = '2BZWAROTK578H7MG9YPWT057NN6IN8T1'; // gitleaks:allow
export const J_AND_T_SIGNING_KEY = 'cteezp48358yyn6t6l9w8wfz2wctuqs7'; // gitleaks:allow
/** The zone the request names, which the reply writes every scan time in: UTC, so each is an instant. */
export const J_AND_T_ZONE = 'GMT+0000';
// A long history is a few kilobytes.
export const J_AND_T_MAX_BYTES = 512 * 1024;
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|AwsWafIntegration|awswaf\.com/i;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The page reads a reply as an answer only with this code.
const ANSWERED = 1;
// A signature that does not check out, and missing or invalid parameters: the lookup no longer takes the request as sent.
const REFUSED_REQUEST = new Set([999001010, 999001030, 999001031]);
const THROTTLED = /too many|too frequent|frequently|rate limit|请求(?:过于)?频繁|访问(?:过于)?频繁/i;
// Fields that could name the waybill a scan belongs to.
const IDENTITY = ['waybillNo', 'billCode', 'keyword'] as const;
// J&T's number for the scan's type, such as 94 for a delivery round: `code` in the UK, `trackCode` in Germany and Australia.
const SCAN_TYPE = /^[1-9]\d{0,3}$/;
/** The steps of a parcel's round, whose sentences name the courier who brings it. */
const ON_ROUND: ReadonlySet<string | undefined> = new Set(['out_for_delivery', 'failed_attempt', 'delivered']);
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/**
 * The page's signature of a request: MD5, in capitals, of the app id, the
 * timestamp, the nonce, the JSON body with its keys sorted and the key.
 */
export function jAndTSignature(timestamp: string, nonce: string, sortedBody: string, key = J_AND_T_SIGNING_KEY): string {
  return createHash('md5').update(`${J_AND_T_APP_ID}${timestamp}${nonce}${sortedBody}${key}`).digest('hex').toUpperCase();
}

/** The page's request for one waybill: its body, and its headers signed over the same fields with their keys sorted. */
export function jAndTRequest(network: JAndTNetwork, number: string): { body: string; headers: Record<string, string> } {
  const timestamp = String(Date.now());
  const nonce = String(Math.random());
  return {
    body: JSON.stringify({ waybillNos: [number], langType: 'EN' }),
    headers: {
      langType: 'EN', appId: J_AND_T_APP_ID, timestamp, nonce, ...network.country, key: J_AND_T_SIGNING_KEY,
      sign: jAndTSignature(timestamp, nonce, JSON.stringify({ langType: 'EN', waybillNos: [number] })),
      timezone: J_AND_T_ZONE,
    },
  };
}

/** A waybill for the network's tracker, in upper case as it prints them; anything else is not one it issues. */
export function normalizeJAndTNumber(network: JAndTWaybills, raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!network.number.test(number)) throw new InvalidInputError(network.provider, network.layout);
  return number;
}

/** Any waybill a record names must be the one asked. */
export function checkJAndTIdentity(network: JAndTWaybills, record: Record<string, unknown>, number: string): void {
  for (const key of IDENTITY) {
    const value = record[key];
    if (value === null || value === undefined || value === '') continue;
    if (typeof value !== 'string') throw new SchemaError(network.provider, `${network.provider} returned an invalid ${key}`);
    // The whole value, normalized: a different waybill's suffix must not be cut off before comparing.
    if (normalizeTrackingNumber(value).toUpperCase() !== number) {
      throw new IndeterminateError(network.provider, `${network.provider} answered for another waybill`);
    }
  }
}

/** A scan's instant: `scanTime`, which the reply writes in the zone the request named, UTC. */
function scanTime(network: JAndTNetwork, row: Record<string, unknown>): string {
  const match = WALL_CLOCK.exec(typeof row.scanTime === 'string' ? row.scanTime.trim() : '');
  const clock = match ? `${match[1]}T${match[2]}` : '';
  const parsed = DateTime.fromISO(clock, { zone: 'UTC' });
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== clock) {
    throw new SchemaError(network.provider, `${network.provider} returned an invalid scan time`);
  }
  return parsed.toISO({ suppressMilliseconds: true });
}

/** A scan as its sentence (`customerTracking`) tells it, whom the sentence names and where it says the parcel was left. */
function readScan(network: JAndTNetwork, row: Record<string, unknown>): JAndTScan | null {
  if (typeof row.customerTracking !== 'string' || !clean(row.customerTracking)) return null;
  const sentence = clean(row.customerTracking, 1000);
  const prepared = network.wording ? network.wording(sentence) : sentence;
  return { description: jAndTShown(prepared), wording: jAndTWording(prepared).slice(0, 300),
    receiver: jAndTReceiver(prepared), recipient: jAndTRecipient(prepared), courier: jAndTCourier(sentence),
    note: network.note?.(sentence) };
}

/**
 * One scan: its instant and what it says. It is staged by its words without the
 * people and phones they name. A sentence that is only a phone number is no scan.
 */
function projectRow(network: JAndTNetwork, row: Record<string, unknown>, number: string):
{ key: string; event: CarrierEvent; scan: JAndTScan; back: boolean } | null {
  checkJAndTIdentity(network, row, number);
  const scan = network.scan ? network.scan(row) : readScan(network, row);
  if (!scan) throw new SchemaError(network.provider, `${network.provider} returned a scan without wording`);
  const time = scanTime(network, row);
  const { description, wording, location, label } = scan;
  if (!/\p{L}/u.test(description)) return null;
  const staged = wording || label ? network.stage(wording, label) : null;
  const type = cleanScalar(row.trackCode ?? row.code);
  const code = label ?? (SCAN_TYPE.test(type) ? type : undefined);
  const event: CarrierEvent = {
    time,
    description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([time, description]), event, scan, back: network.startsReturn?.(wording) ?? false };
}

/** The refusal or failure a reply that is not an answer stands for. */
export function jAndTFailure(network: JAndTWaybills, payload: Record<string, unknown>): Error {
  const message = clean(payload.msg, 200);
  if (THROTTLED.test(message)) return new RateLimitedError(network.provider, undefined, `${network.provider} refused more lookups for now`);
  if (typeof payload.code === 'number' && REFUSED_REQUEST.has(payload.code)) {
    return new SchemaError(network.provider, `${network.provider} refused the lookup’s signature or parameters`);
  }
  return new IndeterminateError(network.provider, `${network.provider} did not complete the lookup`);
}

/**
 * The reply of `getDetailByWaybillNo` for one waybill: code 1 with one answer
 * in `data` per waybill it knows, which names the waybill in `keyword` and
 * lists its scans in `details`. A waybill it does not know is left out, and
 * the page then says it has no tracking records: not found.
 */
export function parseJAndT(network: JAndTNetwork, payload: unknown, raw: string): CarrierResult {
  const { provider } = network;
  const number = normalizeJAndTNumber(network, raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid envelope`);
  if (payload.code !== ANSWERED) throw jAndTFailure(network, payload);
  const answers = payload.data;
  if (!Array.isArray(answers)) throw new SchemaError(provider, `${provider} returned invalid answers`);
  for (const answer of answers) {
    if (!isRecord(answer) || typeof answer.keyword !== 'string' || !answer.keyword) {
      throw new SchemaError(provider, `${provider} did not name the waybill it answered for`);
    }
    checkJAndTIdentity(network, answer, number);
  }
  if (answers.length > 1) throw new SchemaError(provider, `${provider} returned more than one answer for the waybill`);
  const answer = answers[0] as Record<string, unknown> | undefined;
  if (!answer) throw new NotFoundError(provider);
  return jAndTHistory(network, answer, number);
}

/** The scans an answer for one waybill lists in `details`, as a result. */
export function jAndTHistory(network: JAndTNetwork, answer: Record<string, unknown>, number: string): CarrierResult {
  const { provider } = network;
  const rows = answer.details ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned invalid scans`);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);

  const seen = new Set<string>();
  const scans: { index: number; event: CarrierEvent }[] = [];
  const said = new Map<CarrierEvent, JAndTScan>();
  const turns = new Set<CarrierEvent>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const read = projectRow(network, row, number);
    if (!read || seen.has(read.key)) continue;
    seen.add(read.key);
    scans.push({ index: scans.length, event: read.event });
    said.set(read.event, read.scan);
    if (read.back) turns.add(read.event);
  }
  // A waybill the tracker knows without a scan has no history.
  if (!scans.length) throw new NoHistoryError(provider);
  // Newest first, as the page sorts them by time; scans at one time keep the reply's order.
  const clock = (event: CarrierEvent) => event.time as string;
  const newestFirst = scans.sort((a, b) => clock(b.event).localeCompare(clock(a.event)) || a.index - b.index).map(({ event }) => event);
  // The scans after the one that turns the parcel back are its way to the sender.
  for (const event of newestFirst.slice(0, Math.max(newestFirst.map((scan) => turns.has(scan)).lastIndexOf(true), 0))) {
    if (event.stage) event.stage = returnLegStage(event.stage as Stage);
    event.provider_leg = 'return';
  }

  const newest = newestFirst[0]!;
  const staged = newestFirst.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const delivery = stage === 'delivered' ? said.get(staged!) : undefined;
  const recipient = newestFirst.map((event) => said.get(event)!.recipient).find(Boolean);
  // The courier who collects a parcel from its sender or a shop is nobody the recipient waits for.
  const courier = newestFirst.filter((event) => ON_ROUND.has(event.stage)).map((event) => said.get(event)!.courier)
    .find((named) => named?.name || named?.phone);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(stage === 'delivered' ? { delivered_at: staged!.time! } : {}),
    ...(delivery?.receiver ? { signed_by: delivery.receiver } : {}),
    ...(delivery?.note ? { delivery_note: delivery.note } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(courier?.name ? { courier_name: courier.name } : {}),
    ...(courier?.phone ? { courier_phone: courier.phone } : {}),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/** The reply's JSON; a page or a bot check in its place is a challenge. */
export function readJAndTJson(network: JAndTWaybills, body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    // A JSON lookup answering with a page has been turned away.
    if (CHALLENGE.test(body.slice(0, 64_000)) || /^\s*</.test(body)) {
      throw new ChallengeError(network.provider, `${network.provider} answered with a page instead of its lookup`, { cause });
    }
    throw new SchemaError(network.provider, `${network.provider} returned a reply that is not JSON`, { cause });
  }
}

/** A request to a network's lookup, signed for one try. */
export interface JAndTLookupRequest { readonly url: string; readonly method: 'GET' | 'POST'; readonly headers: Record<string, string>; readonly body?: string }
export interface JAndTOptions { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string }

/** One lookup on a network's host, tried once more when it does not reach the site or hangs. */
export function jAndTLookup(network: Pick<JAndTNetwork, 'id' | 'provider' | 'number' | 'layout'>, request: () => JAndTLookupRequest,
  parse: (payload: unknown) => CarrierResult, options: JAndTOptions, context: TrackingContext): Promise<CarrierResult> {
  const { provider } = network;
  const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
    // Signed afresh for each try, as the page signs each request.
    const { url, method, headers, body } = request();
    const { response, bytes } = await fetchBounded(url, { method, signal, headers: {
      Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(options.userAgent), ...headers,
    }, ...(body === undefined ? {} : { body }) }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: J_AND_T_MAX_BYTES,
      redirect: 'manual', fetcher: options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
    if (REDIRECTS.includes(response.status)) throw new TransportError(provider, `${provider} redirected its tracking lookup`);
    // The lookup answers every waybill with HTTP 200; a 404 is a moved route, not an unknown parcel.
    if (response.status === 404 || response.status === 410) throw new TransportError(provider, `${provider} tracking lookup is unavailable`);
    return parse(readJAndTJson(network, decodeText(bytes)));
  };
  // A request that fails to reach the site, or hangs, gets one more try: the
  // first gets half of the budget, so the retry fits in the rest.
  return runSteps({ carrier: network.id, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
    recorder: options.recorder ?? NOOP_RECORDER }, [
    { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
    networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
  ]);
}

export class JAndTTracker {
  constructor(private readonly network: JAndTNetwork, private readonly options: JAndTOptions = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { network } = this;
    const number = normalizeJAndTNumber(network, raw);
    return jAndTLookup(network, () => {
      const { body, headers } = jAndTRequest(network, number);
      return { url: network.api, method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body };
    }, (payload) => parseJAndT(network, payload, number), this.options, context);
  }
}

/** The network's adapter: the lookup, once more after a request that fails to reach the site, and recognition through it. */
export function jAndTAdapter(network: JAndTNetwork): AdapterFactory {
  return (environment) => {
    const tracker = new JAndTTracker(network, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: network.id, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeJAndTNumber(network, number))),
    };
  };
}
