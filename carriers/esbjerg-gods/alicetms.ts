/**
 * AliceTMS's track and trace, the AngularJS page at t.alicetms.dk that Danish hauliers on the AliceTMS transport
 * system link as `t.alicetms.dk/#/<company>/TrackAndTrace/<number>`. The page posts the company and the number
 * as JSON (`customer`, `shipmentRef`) to `/TrackAndTrace/Trace`, which answers an ASP.NET MVC JSON result whose
 * `Data` lists the company's shipments for the number, and posts the company alone to `/TrackAndTrace/License`
 * for the company's key and number prefix.
 *
 * The page shows each shipment under the sender's reference, else its own (`SenderShipmentRef`, `ShipmentRef`),
 * with the sender's and the recipient's postcode, town and country, a note, references and packages, and its
 * events (`Events`): the time (`Date`, as `/Date(<epoch ms>)/`), the event's name (`EventTypeName`), a note, a
 * photo with its place and a signature with its signer's name. An unknown number gets an empty `Data`, and so
 * does any number asked of a company the platform does not know; the License call answers such a company with
 * a server error.
 *
 * The page reads an event's time as an instant and shows it in the viewer's zone.
 */
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const ALICE_ORIGIN = 'https://t.alicetms.dk';
export const ALICE_TRACE = `${ALICE_ORIGIN}/TrackAndTrace/Trace`;
export const ALICE_LICENSE = `${ALICE_ORIGIN}/TrackAndTrace/License`;

/** A haulier on the platform. */
export interface AliceTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The haulier's companies on the platform, as its links name them; a number is asked of each. */
  readonly companies: readonly string[];
}

// A shipment's reply is a few kilobytes.
const MAX_BYTES = 1024 * 1024;
const MAX_SHIPMENTS = 50;
const MAX_EVENTS = 300;
// The platform publishes no layout: a company's numbers start with its prefix, and the page takes any reference.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// ASP.NET's "/Date(1773134820000)/", epoch milliseconds, with the offset some serializers add after them.
const JSON_DATE = /^\/Date\((\d{12,14})(?:[+-]\d{4})?\)\/$/;
// The numbers a shipment is known by: the sender's reference and the haulier's, then the customer's references.
const NAMES = ['SenderShipmentRef', 'ShipmentRef', 'Reference1', 'Reference2', 'Reference3'] as const;

/** The platform's events carry a name and no code, in the haulier's language: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: unknown) => (typeof value === 'string' ? value.toUpperCase().replace(/\s+/gu, '') : '');

/** The number as the page is asked for it: in capitals, without spaces. */
export function aliceNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} looks shipments up by 5 to 40 letters, digits and hyphens`);
  return number;
}

/** An event's instant, or null for an event the reply leaves undated. */
function readInstant(value: unknown, provider: string): string | null {
  if (value === null || value === undefined) return null;
  const match = typeof value === 'string' ? JSON_DATE.exec(value.trim()) : null;
  const ms = match ? Number(match[1]) : NaN;
  if (!(ms > 946_684_800_000 && ms < 4_102_444_800_000)) throw new SchemaError(provider, `${provider} returned an event without a readable time`);
  return new Date(ms).toISOString();
}

/** What a company holds for a number: the events, where the shipment goes, and who signed for it. */
export interface AliceShipment {
  readonly events: readonly CarrierEvent[];
  readonly facts: Pick<CarrierResult, 'receiver_address' | 'destination_country' | 'signed_by'>;
}

const optional = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/**
 * The recipient's postcode, town and country, which the page shows, and the signer's name on an event
 * the shared rules read as the delivery: a signature at the pickup is the sender's.
 */
function readFacts(shipment: Record<string, unknown>): AliceShipment['facts'] {
  const point = isRecord(shipment.DeliveryPoint) && isRecord(shipment.DeliveryPoint.Address) ? shipment.DeliveryPoint.Address : {};
  const address = [optional(point.Zipcode, 20), optional(point.City, 100)].filter(Boolean).join(' ');
  const country = countryCode(optional(point.Country, 60));
  const scans: readonly unknown[] = Array.isArray(shipment.Events) ? shipment.Events : [];
  const signed = [...scans].reverse().find((scan) => isRecord(scan) && optional(scan.SignatureName, 120)
    && classifyWording(optional(scan.EventTypeName, 200), 'in_transit').stage === 'delivered');
  return {
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(isRecord(signed) ? { signed_by: optional(signed.SignatureName, 120) } : {}),
  };
}

/** A shipment's events with their name and time: notes, places and photos stay out. */
function readEvents(shipment: Record<string, unknown>, provider: string): CarrierEvent[] {
  const scans = shipment.Events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(provider, `${provider} returned an invalid list of events`);
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(provider, `${provider} returned an invalid event`);
    const description = typeof scan.EventTypeName === 'string' ? clean(scan.EventTypeName, 200) : '';
    const time = readInstant(scan.Date, provider);
    if (!description || !time) continue;
    const worded = classifyWording(description, 'in_transit');
    events.push({ time, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  return events;
}

/**
 * What one company holds for the number: null for nothing, else its shipment that names the whole
 * number. Of several such shipments the page keeps those handed in from another company on the platform.
 */
export function parseAliceTrace(body: string, raw: string, provider: string): AliceShipment | null {
  const number = aliceNumber(raw, provider);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch {
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.Data) || reply.Data.length > MAX_SHIPMENTS) {
    throw new SchemaError(provider, `${provider} returned an invalid list of shipments`);
  }
  if (!reply.Data.length) return null;
  if (!reply.Data.every(isRecord)) throw new SchemaError(provider, `${provider} returned an invalid shipment`);
  const named = (reply.Data as Record<string, unknown>[]).filter((shipment) => NAMES.some((name) => squeeze(shipment[name]) === number));
  if (!named.length) throw new IndeterminateError(provider, `${provider} answered for another shipment`);
  const kept = named.length > 1 ? named.filter((shipment) => shipment.FK_Omex_In_ID !== null && shipment.FK_Omex_In_ID !== undefined) : named;
  if (kept.length !== 1) throw new IndeterminateError(provider, `${provider} holds several shipments under the number`);
  return { events: readEvents(kept[0]!, provider), facts: readFacts(kept[0]!) };
}

/** Whether the platform knows the company: its License call answers the company's key. */
export function aliceCompanyKnown(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body.replace(/^\uFEFF/u, ''));
    return isRecord(reply) && isRecord(reply.Data) && typeof reply.Data.License1 === 'string' && reply.Data.License1.length > 0;
  } catch {
    return false;
  }
}

/** The haulier's answer from what each company holds: the events of every shipment found, newest first, once each. */
export function aliceResult(held: readonly (AliceShipment | null)[], provider: string): CarrierResult {
  const shipments = held.filter((shipment): shipment is AliceShipment => shipment !== null);
  if (!shipments.length) throw new NotFoundError(provider);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const event of shipments.flatMap((shipment) => shipment.events)) {
    const key = JSON.stringify([event.time, event.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(provider, undefined, { reason: 'listed' });
  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const { signed_by: signer, ...place } = Object.assign({}, ...shipments.map((shipment) => shipment.facts)) as AliceShipment['facts'];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...place,
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}),
    events,
  };
}

class Tracker {
  constructor(private readonly tenant: AliceTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One of the page's calls, with its JSON body. */
  private async post(url: string, payload: Record<string, string>, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const { provider } = this.tenant;
    const { response, bytes } = await fetchBounded(url, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8', Origin: ALICE_ORIGIN,
        Referer: `${ALICE_ORIGIN}/`, 'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify(payload),
    }, { provider, fetcher: this.options.fetcher, maxBytes: MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 498] });
    if (response.status === 429) throw new RateLimitedError(provider);
    // A redirect, a refusal or a missing route is a moved service; a server error stays the HTTP failure it is.
    if (response.status !== 200) throw new TransportError(provider, `${provider} tracker is unavailable`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  }

  /**
   * Each company asked for the number, and for its key as the page does. A shipment any company holds is the
   * answer; a number none holds is not found only once every company's lookup answered and the platform still
   * knows every company.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider, companies } = this.tenant;
    const traces = companies.map((customer) => this.post(ALICE_TRACE, { customer, shipmentRef: number }, signal, timeoutMs)
      .then((body) => parseAliceTrace(body, number, provider)));
    const licenses = companies.map((customer) => this.post(ALICE_LICENSE, { customer }, signal, timeoutMs).then(aliceCompanyKnown));
    const [held, known] = await Promise.all([Promise.allSettled(traces), Promise.allSettled(licenses)]);
    const found = held.flatMap((outcome) => (outcome.status === 'fulfilled' && outcome.value ? [outcome.value] : []));
    if (found.length) return aliceResult(found, provider);
    const failed = [...held, ...known].find((outcome) => outcome.status === 'rejected');
    if (failed) throw failed.reason;
    if (known.some((outcome) => outcome.status === 'fulfilled' && !outcome.value)) {
      throw new TransportError(provider, `${provider} is no longer a company on its tracker`);
    }
    throw new NotFoundError(provider);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = aliceNumber(raw, this.tenant.provider);
    // The tracker is slow to answer for a number a company does not hold, so the first
    // lookup gets the whole budget; one that fails to reach the tracker gets one more try in what is left.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 45_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, remainingMs) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** A haulier's adapter. Its lookup is too slow for recognition. */
export function aliceAdapter(tenant: AliceTenant): AdapterFactory {
  return (environment) => {
    const tracker = new Tracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
    };
  };
}
