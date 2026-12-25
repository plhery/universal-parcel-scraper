import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { fetchBounded, parseJsonBytes } from '../../core/transport/index.js';
import { parseInpostHubReply } from '../inpost/adapter.js';

/**
 * InPost's tracking hub knows a Mondial Relay parcel by the first twelve digits of its label, the
 * form the lookup asks with, and echoes them. It lists Mondial Relay's scans at the same instants,
 * in its own words, and where InPost's network delivers the parcel, as in Italy, it goes on with
 * the last mile, which Mondial Relay's app and website stop short of.
 */
const HUB = 'https://inposteasy.com/api/tracking/';
const MAX_BYTES = 1_000_000;

/** The countries whose last mile Mondial Relay runs itself: its own sources hold those deliveries. */
export const OWN_LAST_MILE: ReadonlySet<string> = new Set(['FR', 'BE', 'LU', 'ES', 'PT', 'NL']);

/** Whether the hub may hold a last mile that Mondial Relay's answer lacks. */
export function mayHaveInpostLastMile(result: CarrierResult): boolean {
  return result.status !== 'delivered' && result.current_stage !== 'returned'
    && result.events?.find((event) => event.stage)?.return_state !== 'under_way'
    && !OWN_LAST_MILE.has(String(result.destination_country ?? ''));
}

/** The hub's answer for the label's first twelve digits, or null when it does not know them. */
export async function readInpostHub(uid: string, options: {
  signal: AbortSignal;
  timeoutMs: number;
  userAgent: string;
  fetcher?: typeof fetch;
}): Promise<CarrierResult | null> {
  const { response, bytes } = await fetchBounded(`${HUB}${encodeURIComponent(uid)}?language=en`, {
    signal: options.signal,
    headers: { Accept: 'application/json', 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': options.userAgent },
  }, {
    provider: 'InPost tracking',
    timeoutMs: options.timeoutMs,
    maxBytes: MAX_BYTES,
    allowHttpStatuses: [404],
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
  });
  if (response.status === 404) return null;
  return parseInpostHubReply(parseJsonBytes(bytes, 'InPost tracking'), uid);
}

/**
 * Mondial Relay's answer with the hub's scans after its newest, for a parcel the hub delivers outside
 * Mondial Relay's own last mile. Those scans are InPost's and set the parcel's status. They keep their
 * wording without the hub's code, which the parcel app's review reads through InPost's map.
 */
export function withInpostLastMile(result: CarrierResult, hub: CarrierResult): CarrierResult {
  const country = hub.destination_country;
  const newest = Math.max(...(result.events ?? []).map((event) => Date.parse(event.time ?? '')).filter(Number.isFinite));
  if (!country || OWN_LAST_MILE.has(country) || !hub.current_stage || !Number.isFinite(newest)) return result;
  const later: CarrierEvent[] = (hub.events ?? [])
    .filter((event) => Date.parse(event.time ?? '') > newest)
    .map((event) => {
      const kept = { ...event };
      delete kept.provider_code;
      return kept;
    });
  if (!later.length) return result;
  const { pickup_point: point, pickup_code: code, ...rest } = result;
  const delivered = hub.status === 'delivered';
  const goingBack = hub.current_stage === 'returned' || hub.events?.find((event) => event.stage)?.return_state === 'under_way';
  return {
    ...rest,
    status: hub.status,
    current_stage: hub.current_stage,
    last_status_text: hub.last_status_text ?? later[0]!.description,
    last_update: later[0]!.time,
    destination_country: country,
    // The relay or locker Mondial Relay named stays only while the hub has the parcel waiting there.
    ...(point && hub.current_stage === 'ready_for_pickup' ? { pickup_point: point } : {}),
    ...(code && !delivered && !goingBack ? { pickup_code: code } : {}),
    ...(hub.status === 'exception' || hub.current_stage === 'ready_for_pickup' ? { expected_delivery: null } : {}),
    ...(delivered ? { expected_delivery: null, delivered_at: hub.delivered_at ?? later[0]!.time } : {}),
    events: [...later, ...(result.events ?? [])],
  };
}
