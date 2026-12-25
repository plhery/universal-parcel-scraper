
import { accepted, lookupBudget, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { carrierIdsFromPartnerLinks } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/detect.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { collectByDay, lastMovement } from '../../core/result/pickup.js';
import { countryCode, zonedTime } from '../../core/time/index.js';
import { clean, cleanScalar, fetchBounded, parseJsonBytes, UpstreamHttpError, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import type { CarrierId } from '../../generated/catalog.js';
import { classifyPacketaStatus, isPacketaReturn, leftPacketaPoint, packetaEventStage, restatesRegistration, startsReturn } from './status.js';
import { packetaEventLinks, packetaEventText, packetaPlacedText, type PacketaEventLink } from './text.js';

// Protocol provenance:
// - Prior art (structure + contract, verified independently below, MIT):
//   https://github.com/ha-parcel-integrations/ha-packeta (api.py, parcels.py,
//   tests/payloads.py — keyless consumer POST, 200 {item} / 404 notFound).
// - Live verification 2026-09-10: POST
//   https://tracking.packeta.com/api/getPacketById/Z0000000000/en returns
//   HTTP 404 {"error":"notFound"} in ~0.2s with no cookies, headers or account.
//   Expired 2023-era reported Z codes return the same 404 (unknown and expired
//   are intentionally indistinguishable to anonymous callers).
// - Shape reference: the prior-art payload samples (confirmed live 2026-08-19
//   against real delivered parcels; values fictionalized there). The
//   packetStatusId names come from the public tracking page's own script;
//   only "3" (delivered), "4" (cancelled), "5" and "21" (returns) are live-confirmed, the other
//   codes are reconstructed — an unmapped code is schema drift, never a guess.
//   The maps live in status.ts.
const TRACKING_ENDPOINT = 'https://tracking.packeta.com/api/getPacketById';
const TRACKING_LOCALE = 'en';
const DEFAULT_TIMEOUT_MS = 15_000;
/** `fetchBounded` repeats a request that failed in transit once, after this pause. */
const TRANSIENT_RETRY_DELAY_MS = 1_000;
const MAX_RESPONSE_BYTES = 1_000_000;
/** The summary's `packetStatusId` from Packeta's receipt of the parcel until it waits for its recipient. */
const ON_THE_WAY = '31';
// The newest scans whose stage and words stand while the summary reads ON_THE_WAY.
const SCAN_STANDS: Readonly<Record<string, ClassifiedStatus>> = {
  accepted: { status: 'in_transit', stage: 'accepted' },
  out_for_delivery: { status: 'out_for_delivery', stage: 'out_for_delivery' },
};
const MAX_EVENTS_TO_RETURN = 20;
const HANDED_OVER = /^The parcel has been handed over to the carrier\b/;

function parsedTime(value: unknown): { iso: string; timestamp: number } | null {
  const raw = clean(value, 32);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return null;
  // Packeta emits naive wall-clock times with no offset. The backend stamps
  // Europe/Prague time (verified against real parcels by the prior-art client);
  // Romania (EET) depot scans can therefore be off by one hour. Ordering
  // within a parcel is preserved while the zone caveat stays documented here
  // instead of inventing UTC.
  return zonedTime(raw, 'yyyy-MM-dd HH:mm:ss', 'Europe/Prague');
}

export function normalizePacketaTrackingNumber(raw: string): string {
  // The label prints Z before the ten digits; Packeta's API, its older links and brokers show the digits alone.
  const digits = /^Z?(\d{10})$/.exec(raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, ''))?.[1];
  if (!digits) {
    throw new InvalidInputError('Packeta', 'Packeta tracking requires a ten-digit packet number, with or without its Z prefix');
  }
  return `Z${digits}`;
}

export function packetaTrackingUrl(rawTrackingNumber: string): string {
  // Canonical path form: the legacy ?id= form 301-redirects here (verified live).
  return `https://tracking.packeta.com/en/${encodeURIComponent(normalizePacketaTrackingNumber(rawTrackingNumber))}`;
}

interface PacketaScan { event: CarrierEvent; links: PacketaEventLink[]; timestamp: number }

/** The country of a partner's branch, whose name opens with it: "ES MRW HD", "HU Fox Post Box". */
function branchCountry(name: unknown): string | null {
  const code = /^([A-Z]{2}) \S/.exec(clean(name, 300))?.[1];
  return code ? countryCode(code) : null;
}

/**
 * The point as Packeta's own directory writes it: its name, its street and its town, one a line. A branch without that
 * entry is told by its one-line name, which often holds the address too.
 */
function branchPoint(item: Record<string, unknown>): string | null {
  const lines = typeof item.branchAddressFull === 'string'
    ? item.branchAddressFull.split('\n').map((line) => clean(line, 160)).filter(Boolean) : [];
  return (lines.length > 1 ? lines.join('\n') : clean(item.branchAddress, 300)) || null;
}

/**
 * The links that name the partner delivering the parcel. The number a parcel gets when it is registered can be the
 * courier's that collects it from the sender (ORLEN Paczka, for one to a Packeta point in Hungary), so until Packeta
 * has handed the parcel over, a link counts only for a partner that serves the country of the branch.
 */
function deliveringLinks(scans: readonly PacketaScan[], country: string | null): PacketaEventLink[] {
  const handedOver = scans.filter(({ event }) => HANDED_OVER.test(event.description ?? '')).flatMap(({ links }) => links);
  if (handedOver.length || !country) return handedOver;
  return scans.flatMap(({ links }) => links).filter(({ url }) => carrierIdsFromPartnerLinks([url], 'packeta')
    .some((partner) => CARRIER_DEFINITIONS[partner as CarrierId].countries?.includes(country)));
}

/**
 * The delivery partner a hand-off sentence links to, when the catalog knows
 * the link's host. Its number is kept only when the link holds it and that
 * carrier's own rules offer it: a brand's host can serve other networks.
 */
function deliveryPartner(links: readonly PacketaEventLink[]): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const [partner, ...others] = carrierIdsFromPartnerLinks(links.map(({ url }) => url), 'packeta');
  if (!partner || others.length) return {};
  const number = links.map(({ url, text }) => ({ url, number: text.replace(/\s/g, '').toUpperCase() }))
    .find(({ url, number }) => number && url.toUpperCase().includes(number)
      && carrierIdsFromPartnerLinks([url], 'packeta')[0] === partner
      && (detectCarrierMatch(number).candidates as string[]).includes(partner))?.number;
  return { delivery_carrier: partner, ...(number ? { delivery_tracking_number: number } : {}) };
}

export function parsePacketaTrackingResponse(payload: unknown, trackingNumber: string): CarrierResult {
  const requested = normalizePacketaTrackingNumber(trackingNumber);
  if (!isRecord(payload)) throw new SchemaError('Packeta', 'Packeta returned an invalid tracking response');
  const item = payload.item;
  // Only the named notFound error establishes absence; other API errors say
  // nothing about the requested parcel.
  if (!isRecord(item)) {
    if (payload.error === 'notFound') throw new NotFoundError('Packeta');
    if (typeof payload.error === 'string') throw new IndeterminateError('Packeta', 'Packeta returned a tracking error');
    throw new SchemaError('Packeta', 'Packeta returned an invalid tracking response');
  }
  const returned = typeof item.barcode === 'string'
    ? item.barcode.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '') : '';
  if (!returned) throw new SchemaError('Packeta', 'Packeta did not return a shipment identifier');
  if (returned !== requested && returned !== requested.slice(1)) {
    throw new SchemaError('Packeta', 'Packeta returned a different shipment');
  }
  const code = clean(item.packetStatusId, 16);
  const classified = classifyPacketaStatus(code);
  const rawDetails = item.trackingDetails;
  if (rawDetails !== undefined && !Array.isArray(rawDetails)) {
    throw new SchemaError('Packeta', 'Packeta returned invalid tracking history');
  }
  const parsed: PacketaScan[] = [];
  const seen = new Set<string>();
  (Array.isArray(rawDetails) ? rawDetails : []).filter(isRecord).slice(0, 500).forEach((rawEvent) => {
    const time = parsedTime(rawEvent.time);
    // A hand-off sentence links the partner's number to its tracker. The
    // number stays in the wording; the link names the partner.
    const raw = typeof rawEvent.text === 'string' ? rawEvent.text : '';
    const sentence = packetaEventText(raw);
    if (!time || !sentence) return;
    const { description, location } = packetaPlacedText(sentence);
    const identity = `${time.iso}\u0000${sentence}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    const stage = packetaEventStage(description);
    parsed.push({
      // Unrecognized sentences keep no stage so schema drift surfaces as a
      // data outcome instead of a wrong movement claim.
      event: { time: time.iso, location, description, ...(stage ? { stage } : {}) },
      links: packetaEventLinks(raw),
      timestamp: time.timestamp,
    });
  });
  // The second line of a registration Packeta writes in two is the same step: it goes beside the first.
  const registeredAt = new Set(parsed.filter(({ event }) => event.stage === 'registered' && !restatesRegistration(event.description))
    .map(({ timestamp }) => timestamp));
  for (let index = parsed.length - 1; index >= 0; index -= 1) {
    const { event, timestamp } = parsed[index]!;
    if (restatesRegistration(event.description) && registeredAt.has(timestamp)) parsed.splice(index, 1);
  }
  if (listsNewestFirst(parsed.map(({ event }) => event)) === false) parsed.reverse();
  parsed.sort((left, right) => right.timestamp - left.timestamp);
  // Only the first receipt accepts the parcel: one after it, or after a courier set the parcel on its way
  // to the depot, is a step on the way.
  let moved = false;
  let returning = false;
  for (const { event } of [...parsed].reverse()) {
    if (moved && event.stage === 'accepted') event.stage = 'in_transit';
    moved ||= event.stage !== undefined && !['registered', 'pending'].includes(event.stage);
    // An uncollected parcel's scans after its storage period are the way back to its sender, whose own sentence ends it:
    // "The parcel is with you" is the recipient's after all.
    returning = startsReturn(event.description) || (returning && event.stage !== 'delivered');
    if (returning) Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }
  const events = parsed.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);
  // The summary turns to ON_THE_WAY as soon as Packeta has received the parcel and keeps it until the point holds it:
  // while the newest scan is that receipt, or the last leg on its way to the recipient, its stage and words stand.
  const ahead = code === ON_THE_WAY ? SCAN_STANDS[String(events[0]?.stage)] : undefined;
  const current: ClassifiedStatus | undefined = ahead ?? classified;
  const statusText = (!ahead && clean(item.packetStatus, 500)) || events[0]?.description || 'Tracking information received';
  // The branch (Z-BOX/partner shop) is the only pickup signal — Packeta exposes no ETA.
  // For a parcel another carrier delivers, courierId is "1" and branchAddress
  // names that carrier's branch and its country, no point's address, which
  // Packeta's own page does not link to. The branch of a parcel returned, cancelled or closed is a depot or
  // the point it no longer goes to or waits at, and a delivered one keeps its branch only when its last
  // movement made it ready for pickup there.
  const sender = clean(item.sender, 200) || null;
  const byPartner = cleanScalar(item.courierId, 8) === '1';
  const country = byPartner && !isPacketaReturn(code) ? branchCountry(item.branchAddress) : null;
  const partner = {
    ...deliveryPartner(deliveringLinks(parsed, country)),
    ...(country ? { destination_country: country } : {}),
  };
  const atPoint = !byPartner && !leftPacketaPoint(code)
    && (current?.stage !== 'delivered' || lastMovement(events) === 'ready_for_pickup');
  const pickupPoint = atPoint ? branchPoint(item) : null;
  const deliveredAt = current?.status === 'delivered' ? events[0]?.time ?? null : null;
  const recipient = clean(item.recipientName, 200);
  const address = clean(item.recipientAddress, 300);
  const receiver: Pick<CarrierResult, 'receiver_name' | 'receiver_address'> = {
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
  };
  if (!current) {
    return {
      status: 'unknown',
      last_status_text: statusText,
      last_update: events[0]?.time ?? null,
      expected_delivery: null,
      timezone: 'Europe/Prague',
      ...(sender ? { sender_name: sender } : {}),
      ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
      ...receiver,
      ...partner,
      events,
    };
  }
  return {
    status: current.status,
    current_stage: current.stage,
    // packetStatus is the backend's fixed English wording for the requested
    // locale.
    last_status_text: statusText,
    last_update: events[0]?.time ?? null,
    expected_delivery: null,
    timezone: 'Europe/Prague',
    ...(sender ? { sender_name: sender } : {}),
    ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...collectByDay(current.stage, item.storedUntil),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...receiver,
    ...partner,
    events,
  };
}

export class PacketaTracker {
  readonly timeoutMs: number;
  readonly fetcher: typeof fetch | undefined;
  private readonly userAgent: string;

  constructor(options: { timeoutMs?: number; fetcher?: typeof fetch; userAgent?: string } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetcher = options.fetcher;
    this.userAgent = userAgentOf(options.userAgent);
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('Packeta timeout must be positive');
    }
  }

  async fetch(rawTrackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const trackingNumber = normalizePacketaTrackingNumber(rawTrackingNumber);
    // The default budget covers the request, the pause and the one transient retry.
    const budget = lookupBudget(context, 2 * this.timeoutMs + TRANSIENT_RETRY_DELAY_MS);
    const url = `${TRACKING_ENDPOINT}/${encodeURIComponent(trackingNumber)}/${TRACKING_LOCALE}`;
    const { response, bytes } = await fetchBounded(url, {
      method: 'POST',
      signal: budget.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': this.userAgent,
      },
    }, {
      provider: 'Packeta tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      retryTransient: true,
      deadline: budget.deadline,
      allowHttpError: true,
      fetcher: this.fetcher,
    });
    if (response.status === 404) {
      let payload: unknown;
      try { payload = parseJsonBytes(bytes, 'Packeta tracking'); } catch { /* An error page proves no shipment outcome. */ }
      if (isRecord(payload) && payload.error === 'notFound') throw new NotFoundError('Packeta');
      throw new IndeterminateError('Packeta', 'Packeta returned an unrecognized not-found response');
    }
    if (!response.ok) throw new UpstreamHttpError('Packeta tracking', response.status);
    return parsePacketaTrackingResponse(parseJsonBytes(bytes, 'Packeta tracking'), trackingNumber);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PacketaTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'packeta',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePacketaTrackingNumber(number))),
  };
};
