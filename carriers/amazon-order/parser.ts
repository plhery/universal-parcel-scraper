import { load, type CheerioAPI } from '../../core/transport/html.js';
import { IANAZone } from 'luxon';
import { AMAZON_STORE_COUNTRIES } from '../../core/catalog/amazon.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { IndeterminateError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryTimeZone } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { amazonDeliveryDay, amazonPromiseDays, type AmazonPromiseWindow } from './promise.js';
import { amazonOrderStage } from './status.js';

export const PROVIDER = 'Amazon';
export const MAX_BYTES = 3_000_000;

/** The JSON Amazon renders the shared page from, in its `page-state` script. */
function pageState($: CheerioAPI): Record<string, unknown> {
  const scripts = $('script[type="a-state"]').filter((_index, node) => {
    try {
      const key: unknown = JSON.parse($(node).attr('data-a-state') ?? '');
      return isRecord(key) && key.key === 'page-state';
    } catch { return false; }
  });
  if (scripts.length !== 1) throw new SchemaError(PROVIDER, 'Amazon returned no parcel state');
  let state: unknown;
  try { state = JSON.parse(scripts.first().text()); } catch { throw new SchemaError(PROVIDER, 'Amazon returned an invalid parcel state'); }
  if (!isRecord(state)) throw new SchemaError(PROVIDER, 'Amazon returned an invalid parcel state');
  return state;
}

/** How a shared page was opened: a parcel's link, or a gift's, which a buyer shares with the gift's recipient. */
const SHARED_VISITS = new Set(['SHARED_PACKAGE_TRACKING', 'SHARED_GIFT_TRACKING']);

/** The page's sign-in link carries the share token it was opened with. */
function sharedToken(state: Record<string, unknown>): string | undefined {
  if (typeof state.visitTrigger !== 'string' || !SHARED_VISITS.has(state.visitTrigger) || typeof state.signInRedirectUrl !== 'string') return undefined;
  try {
    const url = new URL(state.signInRedirectUrl, 'https://www.amazon.com');
    return url.pathname.startsWith('/progress-tracker/package/share') ? url.searchParams.get('shareToken')?.toLowerCase() : undefined;
  } catch { return undefined; }
}

const text = (value: unknown) => (typeof value === 'string' && value !== 'NOT_APPLICABLE' ? clean(value, 80) : '') || undefined;

// Amazon's South African page says "Aramex Australia" for the parcels Fastway South Africa, Aramex's franchise
// there, scans; Aramex Australia knows none of them.
const STORE_CARRIERS: Readonly<Record<string, Readonly<Record<string, string>>>> = { 'co.za': { 'aramex-au': 'fastway-za' } };

/**
 * The third-party carrier the page says delivers the parcel ("Delivery By
 * COLIS PRIVE", "Enviado con Correos Express"). The heading's words before the
 * name are in the page's language, so the carrier is the longest run of words
 * ending the heading that the catalog knows, by itself or in the store's
 * country. A seller's name on a seller-fulfilled order has a heading of its own
 * and is never read.
 */
function namedCarrier($: CheerioAPI, store: string): string | undefined {
  const headings = $('#carrierRelatedInfo-container').find('h1.widgetHeader, h1.carrierRelatedInfo-mfn-carrierNameTitle')
    .map((_index, node) => clean($(node).text(), 120)).get().filter(Boolean);
  if (headings.length !== 1) return undefined;
  const words = headings[0]!.split(' ');
  const country = AMAZON_STORE_COUNTRIES[store];
  for (let size = Math.min(words.length - 1, 4); size > 0; size--) {
    const name = words.slice(-size).join(' ');
    const carrier = carrierIdFromName(name) ?? (country ? carrierIdFromName(`${name} ${country}`) : undefined);
    if (carrier && carrier !== 'unknown' && !carrier.startsWith('amazon')) return STORE_CARRIERS[store]?.[carrier] ?? carrier;
  }
  return undefined;
}

// The stages whose promise line is a delivery day: a delivered, returned or lost parcel's line is not one.
const PROMISED: ReadonlySet<Stage> = new Set(['registered', 'in_transit', 'out_for_delivery']);
// Amazon's own codes for an estimate that no longer holds: the late parcel it apologises for, and the estimate passed,
// the order not shipped yet and the parcel late on its way, whose line can name a new day ("Estimated to arrive by 28
// December").
const LATE = new Set(['EDD_IN_THE_PAST_PRE_FRD', 'SHIPPING_DELAY', 'LATE_LOST_INELIGIBLE']);
const WITHDRAWN = new Set(['LOST', ...LATE]);

/** The page's own clock: its `timezone`, else the store's country's when it keeps one. */
function pageZone(state: Record<string, unknown>, store: string): string | null {
  const stated = typeof state.timezone === 'string' && IANAZone.isValidZone(state.timezone) ? state.timezone : null;
  return stated ?? countryTimeZone(AMAZON_STORE_COUNTRIES[store]);
}

/** The languages a page's line is read in: its `locale`, else English. */
function pageLocales(state: Record<string, unknown>): ReadonlySet<string> {
  const own = typeof state.locale === 'string' && /^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(state.locale) ? state.locale.replace('_', '-') : null;
  return new Set([own ?? 'en', 'en']);
}

/**
 * The delivery day the promise line names, on the page's own clock and in its language. Nothing on a page with an
 * exception, or a stage past delivery; a withdrawn estimate where Amazon says its estimate no longer holds and its
 * line names no day still to come.
 */
function promisedDays(line: string, state: Record<string, unknown>, store: string, stage: Stage | undefined,
  exception: string | undefined, readAt: number): AmazonPromiseWindow & Pick<CarrierResult, 'expected_delivery_withdrawn'> {
  const none = exception && WITHDRAWN.has(exception) ? { expected_delivery_withdrawn: true as const } : {};
  if (exception && !LATE.has(exception) || !line || !stage || !PROMISED.has(stage)) return none;
  const zone = pageZone(state, store);
  if (!zone) return none;
  for (const locale of pageLocales(state)) {
    const read = amazonPromiseDays(line, locale, zone, readAt);
    if (read.found) return read.window ?? none;
  }
  return none;
}

/**
 * The day a delivered parcel's line names ("Delivered 31 October"), as the day alone, with the clock it is counted on.
 * Nothing on a page with an exception, whose line is not a delivery Amazon saw.
 */
function deliveredDay(line: string, state: Record<string, unknown>, store: string, stage: Stage | undefined,
  exception: string | undefined, readAt: number): { last_update_local?: string; timezone?: string } {
  const zone = pageZone(state, store);
  if (exception || stage !== 'delivered' || !line || !zone) return {};
  for (const locale of pageLocales(state)) {
    const { found, day } = amazonDeliveryDay(line, locale, zone, readAt);
    if (found) return day ? { last_update_local: day, timezone: zone } : {};
  }
  return {};
}

/**
 * Amazon's shared tracking page for one parcel of an order: its status and the
 * promise line, read for the delivery day it names or, once delivered, the day of the delivery, without scans. The page names a third-party carrier but never
 * its tracking number.
 */
export function parseAmazonOrder(html: string, token: string, store: string, readAt = Date.now()): CarrierResult {
  const $ = load(html);
  const state = pageState($);
  if (sharedToken(state) !== token.toLowerCase()) {
    throw new IndeterminateError(PROVIDER, 'Amazon did not confirm this parcel for the tracking link');
  }
  const progress = isRecord(state.progressTracker) ? state.progressTracker : {};
  const exception = text(state.exceptionStateIdentifier);
  const status = text(state.shortStatus);
  const code = exception ?? status;
  const reached = amazonOrderStage(status) ?? amazonOrderStage(text(progress.lastReachedMilestone));
  // Late says less than the page's own step: a late parcel out for delivery is out for delivery, a delivered one delivered.
  const stage = exception && LATE.has(exception) ? reached ?? amazonOrderStage(exception) : amazonOrderStage(exception) ?? reached;
  const promise = isRecord(state.promise) ? clean(state.promise.promiseMessage, 200) : '';
  const headline = promise || clean($('h1.pt-promise-main-slot').first().text(), 200);
  const carrier = namedCarrier($, store);
  // The line of a parcel waiting at its pickup point says it was delivered there ("Delivered 21 December").
  const wording = stage === 'ready_for_pickup' ? 'Ready for pickup' : headline || code || null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: wording,
    ...(code ? { provider_code: code } : {}),
    summary_only: true,
    last_update: null,
    ...deliveredDay(headline, state, store, stage, exception, readAt),
    ...promisedDays(headline, state, store, stage, exception, readAt),
    ...(carrier ? { delivery_carrier: carrier } : {}),
    events: [],
  };
}
