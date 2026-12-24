/**
 * SkyNet Pakistan's tracking page, the SkyNet Worldwide Express site's `pk-en/track-shipment?AWB=<n>`, writes the
 * tracker's answer into its own script as `var data={...};`: the waybill, its service and destination, and its events
 * newest first. Each event's clock is an ASP.NET `/Date(ms)/` that holds the scanning place's wall clock as if it were
 * UTC, which the page prints as it comes. The page shows each event's name and details, never the free-text
 * `TrackDetails1`, which can carry phone numbers and names: only the message to the recipient is read there, for the
 * shipper and the duties it names.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, ImportCharges } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';
import { skynetPkStage, statusMap } from './status.js';

const CARRIER = 'skynet-pk';
const PROVIDER = 'SkyNet Pakistan';
export const PAGE = 'https://www.snwwe.com/pk-en/track-shipment?AWB=';
// The page is about 125 kilobytes.
const MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// The page takes any text. Taken here as 6 to 30 letters and digits with a digit: the network's waybills are
// twelve digits, and some members' carry a letter prefix.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const DATA = /\bvar data=(\{.*\});[ \t]*$/m;
const CLOCK = /^\/Date\((\d{12,14})\)\/$/;
// The message to the recipient of a parcel from abroad: "Your Shipment No. <number> from <shipper> is in transit to …",
// then "CAD 15.28 Duty and Tax will need to be paid".
const SHIPPER = /\bYour Shipment No\. ?([A-Z0-9]+) from (.{1,120}?) is in transit to /i;
const DUTIES = /\b([A-Z]{3}) (\d{1,6}(?:\.\d{1,2})?) Duty and Tax will need to be paid\b/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A SkyNet number, upper case and without spaces. */
export function normalizeSkynetPkNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** An event's wall clock: the `/Date(ms)/` read in UTC, which is how the tracker writes the place's clock. */
function eventClock(value: unknown): string {
  const match = CLOCK.exec(typeof value === 'string' ? value : '');
  const date = match ? new Date(Number(match[1])) : null;
  if (!date || Number.isNaN(date.getTime()) || date.getUTCFullYear() < 2001) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event time`);
  }
  return date.toISOString().slice(0, 19);
}

/** The shipper and the duties that the message to the recipient names; the newest message counts. */
function messageFields(history: readonly unknown[], number: string): Pick<CarrierResult, 'sender_name' | 'import_charges'> {
  const notes = history.map((row) => (isRecord(row) ? text(row.TrackDetails1, 2000) : ''));
  const sender = notes.map((note) => SHIPPER.exec(note)).find((match) => match?.[1]!.toUpperCase() === number)?.[2]!.trim();
  const duties = notes.map((note) => DUTIES.exec(note)).find(Boolean);
  const charges: ImportCharges | null = duties && Number(duties[2]) > 0 ? { currency: duties[1]!, customs: Number(duties[2]) } : null;
  return { ...(sender ? { sender_name: sender } : {}), ...(charges ? { import_charges: charges } : {}) };
}

/**
 * The tracking page for one number. The page names the waybill it answers for, which must be the one asked. No
 * events, service or destination is a number the tracker holds nothing under; a waybill with a service or destination
 * but no events is listed without a history. Events are kept newest first with their name's stage, the details the
 * page shows and the place, `town, country`, as the page prints it.
 */
export function parseSkynetPkPage(body: string, raw: string): CarrierResult {
  const number = normalizeSkynetPkNumber(raw);
  const match = DATA.exec(body);
  if (!match) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a page without its tracking data`);
  }
  let data: unknown;
  try {
    data = JSON.parse(match[1]!);
  } catch {
    throw new SchemaError(CARRIER, `${PROVIDER} returned unreadable tracking data`);
  }
  if (!isRecord(data) || typeof data.ShipmentNumber !== 'string') throw new SchemaError(CARRIER, `${PROVIDER} returned invalid tracking data`);
  if (data.ShipmentNumber.trim().toUpperCase() !== number) throw new SchemaError(CARRIER, `${PROVIDER} answered for another waybill`);
  const history = data.tracksHistory ?? [];
  if (!Array.isArray(history) || history.length > MAX_EVENTS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event list`);
  const service = text(data.Service, 120);
  const destination = text(data.Destination, 200).split(',').map((part) => part.trim());
  const country = text(destination.at(-1), 80);
  const town = destination.slice(0, -1).filter(Boolean).join(', ');
  if (!history.length) {
    if (!service && !country && !text(data.Reference, 120)) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
    throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of history as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event`);
    const localTime = eventClock(row.TrackDateTime);
    const name = text(row.TracksEventName, 200);
    const description = text(row.TrackDetails, 500) || name;
    if (!description) continue;
    const place = [text(row.TrackCityName, 120), text(row.CountryName, 120)].filter(Boolean).join(', ');
    const key = JSON.stringify([localTime, name, description, place]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = name ? skynetPkStage(name) : undefined;
    const gap = !mapped && name ? statusGapNote(statusMap, name, normalizeStatusWording(description)) : undefined;
    const worded = mapped || gap !== undefined ? null : classifyWording(description, 'in_transit');
    events.push({ local_time: localTime, description, ...(place ? { location: place } : {}),
      ...(name ? { provider_code: name } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // The town says more than the scans only until one names it.
  const elsewhere = town && !events.some((event) => event.location?.toUpperCase().startsWith(`${town.toUpperCase()},`));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(country ? { destination_country_name: country } : {}),
    ...(elsewhere ? { receiver_address: town } : {}),
    ...messageFields(history, number),
    events,
  };
}

/** One lookup: the tracking page for the number. Only HTTP 200 is an answer. */
async function readSkynetPk(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${PAGE}${encodeURIComponent(number)}`, {
    method: 'GET', signal,
    headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 410, 429, 500] });
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
  }
  return parseSkynetPkPage(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class SkynetPkTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSkynetPkNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSkynetPk(number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SkynetPkTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSkynetPkNumber(number))),
  };
};
