/**
 * Beartrack's tracking widget, for any operator that embeds it. Beartrack is a last-mile system for Chilean and
 * Argentine operators; an operator embeds `tracking-widget.beartrackapp.com/embed/tracking` on its own site.
 * The widget knows the operator by the Referer of the embedding page, whose host Beartrack ties to one operator,
 * and shows only that operator's shipments: another operator's number answers as not found, like an unknown one.
 * A request from a site it has not authorised, or with no Referer, is sent to `/forbidden`. It allows 30 searches
 * a minute from one address.
 *
 * The page for a number, `/embed/tracking/<following number>`, is rendered by Next.js, and the props of its
 * shipment component sit in the page's flight data: `followingNumber`, `error` (`not_found`, `rate_limited`,
 * `unavailable`) and `data` with `shipment` (`currentStatus`, `events` of `status`, `title`, `statusText`,
 * `timestamp` and `note`, and the receiver and destination), `meta` (`lastStatusChange`, `country` and the
 * operator) and `raw`, whose `status` is the shipment's code in Beartrack's status table. The widget's script
 * reads these names.
 *
 * Event times are ISO instants; the widget shows them on Chile's or Argentina's clock.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { beartrackCodeName, beartrackCodeStage, beartrackStage, statusMap } from './status.js';

/** The widget's page for a number, over HTTPS. */
export const BEARTRACK_WIDGET = 'https://tracking-widget.beartrackapp.com/embed/tracking';
// The page for a number is about 17 kB; a long history stays well under this.
export const BEARTRACK_MAX_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 300;
const MAX_CHUNKS = 200;
const MAX_NODES = 100_000;
// Beartrack's following numbers are numeric; the widget suggests six digits or more.
const NUMBER = /^\d{4,20}$/;
// The page's server data, which Next.js streams into the page as script calls.
const FLIGHT = /<script\b[^>]*>\s*self\.__next_f\.push\((\[[\s\S]*?\])\)\s*<\/script>/g;
// Cloudflare's challenge or block page, which the widget's host sits behind.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required)/i;

/** An operator that embeds the widget: its catalog id, its name, and the page of its site that embeds the widget. */
export interface BeartrackTenant {
  readonly carrier: string;
  readonly provider: string;
  readonly site: string;
}

/** A following number, as the widget's address takes it: digits, without spaces or a leading #. */
export function normalizeBeartrackNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '').replace(/^#/u, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} tracking numbers are 4 to 20 digits`);
  return number;
}

/**
 * A value of the server data as the component receives it: React's escapes undone (`$$` for a leading $, `$D`
 * for a date, `$undefined`) and a value the server outlined into a row of its own, which it writes as `$<row>`,
 * read from that row.
 */
function decode(value: unknown, records: ReadonlyMap<string, unknown>, provider: string, budget = { nodes: 0 }, depth = 0): unknown {
  if (++budget.nodes > MAX_NODES || depth > 40) throw new SchemaError(provider, `${provider} returned excessive server data`);
  if (typeof value === 'string') {
    if (!value.startsWith('$')) return value;
    if (value === '$undefined') return undefined;
    if (value.startsWith('$$')) return value.slice(1);
    if (value.startsWith('$D')) return value.slice(2);
    const row = /^\$([0-9a-f]+)$/.exec(value);
    return row ? decode(records.get(row[1]!), records, provider, budget, depth + 1) : value;
  }
  if (Array.isArray(value)) return value.map((item) => decode(item, records, provider, budget, depth + 1));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item, records, provider, budget, depth + 1)]));
  }
  return value;
}

/** The records of the page's server data, by row id. */
function flightRecords(html: string, provider: string): Map<string, unknown> {
  const chunks: string[] = [];
  for (const match of html.matchAll(FLIGHT)) {
    let value: unknown;
    try { value = JSON.parse(match[1]!); } catch (error) { throw new SchemaError(provider, `${provider} returned invalid server data`, { cause: error }); }
    if (Array.isArray(value) && value[0] === 1 && typeof value[1] === 'string') chunks.push(value[1]);
    if (chunks.length > MAX_CHUNKS) throw new SchemaError(provider, `${provider} returned too much server data`);
  }
  const records = new Map<string, unknown>();
  for (const line of chunks.join('').split('\n')) {
    const row = /^([0-9a-f]+):([[{].*)$/.exec(line);
    if (!row) continue;
    // A row that is not JSON is text or a module, never the shipment's props.
    try { records.set(row[1]!, JSON.parse(row[2]!) as unknown); } catch { continue; }
  }
  return records;
}

/** The shipment component's props, from every record of the page: the objects that name the number asked. */
function shipmentProps(html: string, provider: string): Record<string, unknown>[] {
  const records = flightRecords(html, provider);
  const found: Record<string, unknown>[] = [];
  let visited = 0;
  const visit = (node: unknown, depth: number): void => {
    if (++visited > MAX_NODES || depth > 120) throw new SchemaError(provider, `${provider} returned excessive server data`);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
    } else if (isRecord(node)) {
      if (typeof node.followingNumber === 'string' && ('data' in node || 'error' in node)) found.push(node);
      for (const value of Object.values(node)) visit(value, depth + 1);
    }
  };
  for (const record of records.values()) visit(record, 0);
  return found.map((props) => decode(props, records, provider) as Record<string, unknown>);
}

/** An event's code, as Beartrack's status table writes it, or undefined without one. */
function eventCode(value: unknown, provider: string): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^\d{1,4}$/.test(value.trim())) return String(Number(value));
  throw new SchemaError(provider, `${provider} returned an invalid status`);
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/**
 * The widget's page for one number: its events newest first, staged by their codes, and the shipment's stage by
 * its own code. The receiver, the destination, the driver and each event's note are not read.
 */
export function parseBeartrackPage(html: string, raw: string, provider: string): CarrierResult {
  const number = normalizeBeartrackNumber(raw, provider);
  const named = shipmentProps(html, provider).filter((props) => text(props.followingNumber, 80) !== '');
  if (!named.length) {
    if (CHALLENGE.test(html)) throw new TransportError(provider, `${provider} tracker answered with a block page`);
    throw new SchemaError(provider, `${provider} returned a page without the shipment`);
  }
  if (named.some((props) => text(props.followingNumber, 80).replace(/\s+/gu, '') !== number)) {
    throw new IndeterminateError(provider, `${provider} answered for another number`);
  }
  const answer = named.find((props) => props.error != null || props.data != null);
  if (!answer) throw new SchemaError(provider, `${provider} returned a page without the shipment`);
  if (answer.error != null) {
    const error = text(answer.error, 80);
    if (error === 'not_found') throw new NotFoundError(provider);
    if (error === 'rate_limited') throw new RateLimitedError(provider);
    if (error === 'unavailable') throw new TransportError(provider, `${provider} tracker could not reach its shipment service`);
    throw new IndeterminateError(provider, `${provider} refused the lookup`);
  }
  const data = answer.data;
  if (!isRecord(data) || !isRecord(data.shipment)) throw new SchemaError(provider, `${provider} returned an invalid shipment`);
  const scans = data.shipment.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(provider, `${provider} returned an invalid list of events`);

  const seen = new Set<string>();
  const events: { at: number; event: CarrierEvent }[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(provider, `${provider} returned an invalid event`);
    const code = eventCode(scan.status, provider);
    // The widget shows an event's title, else its status text, else its code.
    const description = text(scan.title, 300) || text(scan.statusText, 300) || (code ? beartrackCodeName(code) ?? '' : '');
    if (!description) continue;
    const when = explicitOffsetTime(text(scan.timestamp, 64));
    if (!when) throw new SchemaError(provider, `${provider} returned an invalid event time`);
    const key = JSON.stringify([when.timestamp, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = beartrackStage(code, description);
    events.push({ at: when.timestamp, event: { time: when.iso, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  if (!events.length) throw new NoHistoryError(provider, undefined, { reason: 'listed' });

  // Newest first, as the widget sorts them; the reply's own order breaks ties.
  events.sort((a, b) => b.at - a.at);
  const newestFirst = events.map(({ event }) => event);
  const latest = newestFirst[0]!;
  // The shipment's own code is its state; without one, the events lead.
  const current = isRecord(data.raw) ? eventCode(data.raw.status, provider) : undefined;
  const coded = current ? beartrackCodeStage(current) : undefined;
  const lead = coded ? undefined : leadingScan(newestFirst, statusMap);
  const stage = coded ?? lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events: newestFirst,
  };
}

/** The widget's page for the number, asked as the operator's site embeds it. */
export async function readBeartrack(tenant: BeartrackTenant, number: string, request: {
  signal: AbortSignal; timeoutMs: number; fetcher?: typeof fetch; userAgent?: string;
}): Promise<CarrierResult> {
  const from = new URL(tenant.site).host;
  const { response, bytes } = await fetchBounded(`${BEARTRACK_WIDGET}/${encodeURIComponent(number)}?from=${encodeURIComponent(from)}`, {
    signal: request.signal,
    headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'es-CL,es;q=0.9', Referer: tenant.site,
      'User-Agent': userAgentOf(request.userAgent) },
  }, { provider: tenant.provider, fetcher: request.fetcher, maxBytes: BEARTRACK_MAX_BYTES, timeoutMs: request.timeoutMs, redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
  if (response.status === 429) throw new RateLimitedError(tenant.provider);
  // The page answers every number, an unknown one as not found; a site the widget does not know is sent to
  // `/forbidden`, and any other answer is a moved service.
  if (response.status !== 200) throw new TransportError(tenant.provider, `${tenant.provider} tracker is unavailable`, { status: response.status });
  return parseBeartrackPage(decodeText(bytes, 'utf-8'), number, tenant.provider);
}

/** The adapter of an operator that tracks its shipments on Beartrack's widget. */
export function beartrackAdapter(tenant: BeartrackTenant): AdapterFactory {
  return (environment) => {
    const options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = environment;
    const track = async (raw: string, context: TrackingContext = {}): Promise<CarrierResult> => {
      context.signal?.throwIfAborted();
      const number = normalizeBeartrackNumber(raw, tenant.provider);
      const read = (signal: AbortSignal, timeoutMs: number) => readBeartrack(tenant, number,
        { signal, timeoutMs, fetcher: options.fetcher, userAgent: options.userAgent });
      // A lookup that fails to reach the widget, or hangs, gets one more try: the first gets half of the budget.
      return runSteps({ carrier: tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
        recorder: options.recorder ?? NOOP_RECORDER }, [
        { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
        networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
      ]);
    };
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => track(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => track(number, context),
        () => accepted(() => normalizeBeartrackNumber(number, tenant.provider))),
    };
  };
}
