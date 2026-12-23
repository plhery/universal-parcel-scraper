import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { boxNowStatus } from '../box-now/status.js';
import { mbeHubStage } from './status.js';

/**
 * The tracking service of the MBE network's hub, which MBE Croatia's tracker calls from the
 * browser. It answers a code from any MBE country, whatever `countryId` it is sent with.
 */
export const MBE_HUB = 'https://api.mbehub.it/tracking';
// One code's reply is a few kilobytes.
export const MBE_HUB_MAX_BYTES = 512 * 1024;
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|errors\.edgesuite\.net|bm-verify/i;
// "IT0086-0V-0000002ESY-01": the country, the MBE Center's four digits, two and ten letters or
// digits, then the package's two digits, which a code for the whole shipment leaves out. The hub
// finds a code only with its hyphens and in capitals.
const CODE = /^([A-Z]{2})(\d{4})-?([0-9A-Z]{2})-?([0-9A-Z]{10})(?:-?(\d{2}))?$/;
// A package's code, as the hub writes it.
const PACKAGE = /^([A-Z]{2}\d{4}-[0-9A-Z]{2}-[0-9A-Z]{10})-\d{2}$/;
// The courier's own number for a package, which the hub finds too.
const COURIER_NUMBER = /^(?=(?:[A-Z]*\d){6})[0-9A-Z]{8,35}$/;
// "2025-12-10 12:00", the current status's wall clock.
const CURRENT_CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)$/;
// "2026-11-13T10:45:01Z", a scan's wall clock: the Z is no zone, as MBE's own pages show these hours unchanged, except
// on SEUR's scans.
const SCAN_CLOCK = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?Z?$/;
const NOT_FOUND = /^Tracking number not found$/i;
const MAX_SCANS = 300;

/** A shipment or package code of the country given, written with its hyphens as the hub needs it. */
export function normalizeMbeCode(raw: string, country: string, provider: string, name: string): string {
  const parts = typeof raw === 'string' && raw.length <= 64 ? CODE.exec(raw.toUpperCase().replace(/\s+/g, '')) : null;
  if (!parts || parts[1] !== country) {
    throw new InvalidInputError(provider, `${name} tracks a shipment by its code: ${country}, four digits, then two and ten letters or digits`);
  }
  return `${parts[1]}${parts[2]}-${parts[3]}-${parts[4]}${parts[5] ? `-${parts[5]}` : ''}`;
}

/** The country's shipment or package code, else the courier's own number for a package. A code of another country, or a broken one, is neither. */
export function normalizeMbeNumber(raw: string, country: string, provider: string, name: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (COURIER_NUMBER.test(number) && !CODE.test(number) && !number.startsWith(country)) return number;
  return normalizeMbeCode(raw, country, provider, name);
}

/** The hub's reply for one code: the HTTP status and the body, read without judging it. */
export async function readMbeHub(code: string, country: string, options: { provider: string; name: string; signal: AbortSignal; timeoutMs: number;
  fetcher?: typeof fetch; userAgent?: string }): Promise<unknown> {
  const url = `${MBE_HUB}?trackingNumber=${encodeURIComponent(code)}&countryId=${country}`;
  const { response, bytes } = await fetchBounded(url, { method: 'GET', signal: options.signal, headers: {
    Accept: 'application/json', 'User-Agent': userAgentOf(options.userAgent),
  } }, { provider: options.provider, timeoutMs: Math.max(1, Math.floor(options.timeoutMs)), maxBytes: MBE_HUB_MAX_BYTES, redirect: 'manual',
    // The transport files a refusal, a rate limit and a server error by their kind.
    fetcher: options.fetcher, allowHttpStatuses: [...REDIRECTS, 400, 404] });
  if (response.status !== 200 && response.status !== 400 && response.status !== 404) {
    throw new TransportError(options.provider, `${options.name}'s tracking service moved`, { status: response.status });
  }
  const text = decodeText(bytes);
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(options.provider, `${options.name} answered with a browser check`, { status: response.status });
    if (response.status !== 200) throw new TransportError(options.provider, `${options.name}'s tracking service answered HTTP ${response.status}`, { status: response.status });
    throw new SchemaError(options.provider, `${options.name} returned a reply that is not its tracking JSON`);
  }
  if (response.status === 200) return payload;
  const message = isRecord(payload) && typeof payload.message === 'string' ? clean(payload.message, 200) : '';
  // A code the hub holds nothing under; it refuses a malformed one with 400 instead, which the adapter never sends.
  if (response.status === 404 && NOT_FOUND.test(message)) throw new NotFoundError(options.provider);
  if (response.status === 400) throw new SchemaError(options.provider, `${options.name}'s tracking service refused a well-formed code`);
  throw new TransportError(options.provider, `${options.name}'s tracking service answered HTTP ${response.status}`, { status: response.status });
}

function text(value: unknown, provider: string, name: string, max = 300): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(provider, `${name} returned an invalid tracking field`);
  return clean(value, max);
}

function wallClock(value: string, pattern: RegExp): string | undefined {
  const parts = pattern.exec(value);
  const date = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  return parts && date ? `${date}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}` : undefined;
}

/**
 * BOX NOW's clock, in UTC, as the hub gives it: read as Rome's and written in UTC again, so an hour or two early.
 * BOX NOW's own tracker gives the same scan at the same second of the right hour.
 */
function boxNowTime(local: string): string {
  return DateTime.fromISO(local, { zone: 'utc' }).setZone('Europe/Rome').setZone('utc', { keepLocalTime: true })
    .toISO({ suppressMilliseconds: true })!;
}

// SEUR's scans, whose Spanish wall clock the hub turns into UTC: SEUR's own tracker gives each an hour later in winter.
const SEUR = /^SEUR\b/i;

/**
 * The courier the hub names, with its own number: when that courier's rules claim the number
 * whole at high confidence and the hub's name for the courier starts with that carrier's, or
 * when the name is one courier's in full and its rules allow the number.
 */
function handoff(courier: string, reference: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = normalizeTrackingNumber(reference);
  if (!/^[A-Z0-9]{8,40}$/.test(number)) return {};
  const match = detectCarrierMatch(number);
  const named = carrierIdFromName(courier);
  if (named && (match.candidates as readonly string[]).includes(named)) return { delivery_carrier: named, delivery_tracking_number: number };
  const brand = match.carrier.split('-')[0]!.toUpperCase();
  if (match.confidence !== 'high' || match.carrier === 'unknown' || !new RegExp(`^${brand}\\b`).test(courier.toUpperCase())) return {};
  return { delivery_carrier: match.carrier, delivery_tracking_number: number };
}

/**
 * The hub's reply for one code: one entry per package, `IT0086-0V-0000002ESY-01` for the first.
 * Each names the courier, its number, the current status with its clock and, for couriers the
 * hub follows, their scans newest first, with the courier's wording and the hub's own code. A
 * delivered package may name who signed for it. A code for the whole shipment reads its first
 * package, and a courier's number the package it is on. A country's adapter may stage the wordings its own tracker shows
 * first; the hub's map stages the rest. BOX NOW's scans come as its API's codes, worded and staged
 * as its adapter does.
 */
export function parseMbeHub(payload: unknown, code: string, provider: string, name: string,
  stageOf: (wording: string, code: string) => ClassifiedWording | null = mbeHubStage): CarrierResult {
  const invalid = (message: string): never => { throw new SchemaError(provider, message); };
  if (!Array.isArray(payload) || payload.length > 99) return invalid(`${name} returned a reply that is not its tracking list`);
  // A courier's number has no hyphen; the reply then holds every package of its shipment.
  const byCourier = !code.includes('-');
  const packages = payload.map((entry) => {
    if (!isRecord(entry)) return invalid(`${name} returned an invalid package`);
    const number = text(entry.mbeTrackingNumber, provider, name, 64);
    return { entry, number, shipment: PACKAGE.exec(number)?.[1] };
  }).sort((a, b) => a.number.localeCompare(b.number));
  const shipment = byCourier ? packages[0]?.shipment : code.replace(/-\d{2}$/, '');
  if (packages.some((item) => !item.shipment || item.shipment !== shipment)) return invalid(`${name} answered for another code`);
  const carries = (field: 'packageTrackingNumber' | 'courierTracking') => packages.find(({ entry }) => (
    normalizeTrackingNumber(text(entry[field], provider, name, 64)) === code));
  const chosen = byCourier ? carries('packageTrackingNumber') ?? carries('courierTracking')
    : code === shipment ? packages[0] : packages.find((item) => item.number === code);
  if (!chosen) return invalid(`${name} returned no package for the number asked`);
  const { entry } = chosen;
  const courier = text(entry.courierName, provider, name, 80);
  const reference = text(entry.packageTrackingNumber, provider, name, 64) || text(entry.courierTracking, provider, name, 64);
  const partner = handoff(courier, reference);
  const histories = entry.histories ?? [];
  if (!Array.isArray(histories) || histories.length > MAX_SCANS) return invalid(`${name} returned an invalid history`);

  const events: CarrierEvent[] = histories.map((scan) => {
    if (!isRecord(scan)) return invalid(`${name} returned an invalid scan`);
    const description = text(scan.courierStatusDescription, provider, name) || text(scan.mbeCodeDescr, provider, name, 80);
    const local = wallClock(text(scan.date, provider, name, 40), SCAN_CLOCK);
    if (!description || !local) return invalid(`${name} returned a scan without its wording or clock`);
    const place = text(scan.city, provider, name, 120);
    if (partner.delivery_carrier === 'box-now') {
      const type = text(scan.courierStatus, provider, name, 64) || description;
      const { wording, stage } = boxNowStatus(type);
      // A new parcel's place is its sender.
      return { time: boxNowTime(local), description: wording, provider_code: type, ...(place && type !== 'new' ? { location: place } : {}),
        ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    }
    const staged = stageOf(description, text(scan.mbeCode, provider, name, 8));
    return { ...(SEUR.test(courier) ? { time: `${local}Z` } : { local_time: local }), description, ...(place ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  // A courier the hub does not follow scan by scan leaves its current status alone, dated.
  const currentText = text(entry.currentCourierStatusDescr, provider, name) || text(entry.currentCourierStatus, provider, name);
  const currentClock = wallClock(text(entry.trackingDate, provider, name, 40), CURRENT_CLOCK);
  if (!events.length && currentText && currentClock && partner.delivery_carrier !== 'box-now') {
    const staged = stageOf(currentText, '');
    events.push({ local_time: currentClock, description: currentText, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) {
    throw new NoHistoryError(provider, undefined, { reason: 'listed',
      deliveryCarrier: partner.delivery_carrier ?? undefined, deliveryTrackingNumber: partner.delivery_tracking_number ?? undefined });
  }
  // Every scan of one courier has the same clock, an instant or a wall clock.
  events.sort((a, b) => (b.time ?? b.local_time!).localeCompare(a.time ?? a.local_time!));
  const newest = events[0]!;
  const signer = newest.stage === 'delivered' ? text(entry.signature, provider, name, 160) : '';
  // Every stage here is one mbeHubStage gave.
  const current = newest.stage ? { stage: newest.stage as Stage, source: newest.stage_source! } : null;
  return { status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: newest.description!, last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time! }), expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}), ...partner, events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}) };
}

/** One country's MBE network, as its adapter asks the hub for it. */
export interface MbeCountry { readonly id: string; readonly name: string; readonly country: string }

/** Reads the hub alone, for a country whose own tracker answers no plain HTTP client or is the hub's. */
export class MbeHubTracker {
  constructor(private readonly site: MbeCountry, private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { id, name, country } = this.site;
    const number = normalizeMbeNumber(raw, country, id, name);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => parseMbeHub(
      await readMbeHub(number, country, { provider: id, name, signal, timeoutMs, fetcher: this.options.fetcher, userAgent: this.options.userAgent }),
      number, id, name);
    // A read that fails to reach the hub, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: id, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** The adapter of a country read from the hub alone. */
export const mbeHubAdapter = (site: MbeCountry): AdapterFactory => (environment) => {
  const tracker = new MbeHubTracker(site, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: site.id, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
