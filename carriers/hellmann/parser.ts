import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { windowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { hellmannStage } from './status.js';

export const PROVIDER = 'Hellmann Worldwide Logistics';
export const HELLMANN_ORIGIN = 'https://public-road.tracking.hellmann.net';
export const HELLMANN_MAX_BYTES = 200_000;

export function normalizeHellmannPackage(raw: string): string {
  const number = raw.length <= 80 ? normalizeTrackingNumber(raw) : '';
  if (!/^00\d{18}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Hellmann road tracking takes a package NVE');
  return number;
}

export function hellmannPackageUrl(raw: string): string {
  const url = new URL('/public/api/v1/road/search', HELLMANN_ORIGIN);
  url.searchParams.set('hps.collino', normalizeHellmannPackage(raw));
  return url.href;
}

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

const written = (value: unknown): string => typeof value === 'string' ? value : '';
const WALL_CLOCK = /^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?$/;
const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/;
const isClock = (value: unknown): value is string => typeof value === 'string' && WALL_CLOCK.test(value)
  && DateTime.fromISO(value, { zone: 'UTC', setZone: true }).isValid;

/** The steps of a shipment in the page's order and words: its flag, its clock, its words, those of an international one, its place. */
const STEPS: ReadonlyArray<readonly [flag: string, clock: string, words: string, abroad?: string, place?: string]> = [
  ['shipmentInDb', 'shipmentInDbDate', 'Your shipment was announced digitally'],
  ['shipmentWasTakenOverIcon', 'shipmentWasTakenOverIconDate', 'We have picked up your shipment', undefined, 'shipmentWasTakenOverLocation'],
  ['shipmentOnRouteToDepotIcon', 'shipmentOnRouteToDepotIconDate', 'We’re on the way to your region', 'We’re on the way to the destination country'],
  ['shipmentDischargedIcon', 'shipmentDischargedIconDate', 'The shipment has arrived in your region',
    'The shipment has arrived in the destination country', 'shipmentDischargedLocation'],
  ['shipmentOnRouteToConsigneeIcon', 'shipmentOnRouteToConsigneeIconDate', 'We’re delivering your shipment'],
  ['shipmentDeliveredIcon', 'shipmentDeliveredIconDate', 'Your shipment has been delivered'],
];
const PARTLY = 'The shipment has been partly delivered', RETURNED = 'Your shipment has been returned to the sender';

interface Step { description: string; stage?: Stage; clock: string | null; location?: string }

/** The steps the shipment has taken, oldest first. The page lists the same, and a step without its clock too. */
function stepsOf(data: Record<string, unknown>, icons: Record<string, unknown>, delivered: string): Step[] {
  // A direct load goes by other steps: there the delivery round's flag stands for the drive to the region.
  if (data.roadProduct === 'DirectLoad') return [];
  return STEPS.filter(([flag]) => icons[flag] === true).map(([flag, clock, words, abroad, place]) => {
    const description = flag === 'shipmentDeliveredIcon' ? delivered : data.reportType === 'INTERNATIONAL' && abroad ? abroad : words;
    const [, country, city] = /(?:^|\/)([A-Z]{2})\/([^/]{1,80})$/.exec(place ? written(icons[place]) : '') ?? [];
    return { description, stage: hellmannStage(description)?.stage, clock: isClock(icons[clock]) ? icons[clock] : null,
      ...(city ? { location: `${city}, ${country}` } : {}) };
  });
}

/** The announced delivery, by the first of its fields the page would show. */
function estimateOf(data: Record<string, unknown>, round: string | null): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  // The hours of "today" belong to the day the delivery round began: the reply keeps them after the delivery.
  const hours = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(written(data.estimatedDeliveryToday));
  if (hours && round) return windowEstimate(`${round.slice(0, 10)}T${hours[1]}`, `${round.slice(0, 10)}T${hours[2]}`);
  const [, date, month, year, from, to] = /^(\d{2})(\d{2})(20\d{2})(?: (\d{2}:\d{2})-(\d{2}:\d{2}))?$/.exec(written(data.deliveryNotificationDate)) ?? [];
  if (year) return windowEstimate(`${year}-${month}-${date}${from ? `T${from}` : ''}`, `${year}-${month}-${date}${to ? `T${to}` : ''}`);
  const day = [data.premiumServiceFixDate, data.edaPredictionDate].map(value => /^20\d{2}-\d{2}-\d{2}/.exec(written(value))?.[0]).find(Boolean);
  return { expected_delivery: day ?? null };
}

/**
 * The anonymous road reply tells of the whole shipment the package belongs to: its current status and the steps it has
 * taken. It lists the shipment's packages, as a rule without a status of their own.
 */
export function parseHellmannPackage(text: string, raw: string): CarrierResult {
  const number = normalizeHellmannPackage(raw);
  if (/_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|_Incapsula_Resource/i.test(text.slice(0, 64_000))) {
    throw new ChallengeError(PROVIDER, 'Hellmann answered with a browser check');
  }
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new SchemaError(PROVIDER, 'Hellmann returned an unreadable road summary'); }
  if (!record(data) || typeof data.internalShipmentId !== 'string' || !/^\d{1,30}$/.test(data.internalShipmentId)
      || !Array.isArray(data.collis) || !data.collis.length || data.collis.length > 100) {
    throw new SchemaError(PROVIDER, 'Hellmann changed its road summary');
  }
  const matches = data.collis.filter(colli => record(colli) && colli.nve === number);
  if (matches.length !== 1) throw new IndeterminateError(PROVIDER, 'Hellmann did not uniquely confirm the whole package NVE');
  if (typeof data.roadStatusFilter !== 'string' || !/^[A-Z_]{1,50}$/.test(data.roadStatusFilter)
      || !record(data.roadTransportPlanIcons) || typeof data.roadTransportPlanIcons.shipmentDeliveredIcon !== 'boolean') {
    throw new SchemaError(PROVIDER, 'Hellmann changed its current road status');
  }
  if ((data.roadStatusFilter === 'DELIVERED') !== data.roadTransportPlanIcons.shipmentDeliveredIcon) {
    throw new IndeterminateError(PROVIDER, 'Hellmann returned conflicting current status indicators');
  }
  const matched: unknown = matches[0];
  if (!record(matched) || (matched.status !== undefined && matched.status !== null && typeof matched.status !== 'string')) {
    throw new SchemaError(PROVIDER, 'Hellmann returned no package status');
  }
  // A shipment whose packages carry a status of their own is delivered for this one only when its status says so.
  const each = data.collis.some(colli => record(colli) && typeof colli.status === 'string');
  if (each && (data.roadStatusFilter === 'DELIVERED') !== (matched.status === 'DELIVERED')) {
    throw new IndeterminateError(PROVIDER, 'Hellmann did not confirm delivery of the requested package');
  }
  // A missing package doesn't stop the shipment's delivery, and the reply doesn't say which one is missing.
  const short = matched.status !== 'DELIVERED'
    && (data.shortageWasDelivered === true || data.shortageWillDelivered === true || Boolean(data.shortageRedeliveryDate));
  const steps = stepsOf(data, data.roadTransportPlanIcons, data.returnShipmentOriginal === true ? RETURNED : short ? PARTLY : 'Your shipment has been delivered');
  const events = steps.flatMap(({ clock: at, description, stage, location }): Array<CarrierEvent & { local_time: string }> => at === null ? []
    : [{ ...(ZONED.test(at) ? { time: at } : {}), local_time: at.slice(0, 19), description, ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) }])
    .reverse().sort((a, b) => b.local_time.localeCompare(a.local_time));
  // The reply's own last change can be one the page doesn't show, so it dates only a status without steps.
  const changed = events[0] ? events[0].time ?? events[0].local_time : data.latestActualDateTime;
  if (!isClock(changed)) throw new SchemaError(PROVIDER, 'Hellmann returned no supported last-change clock');
  const newest = steps.at(-1);
  const stage = newest ? newest.stage : hellmannStage(data.roadStatusFilter)?.stage;
  const round = steps.find(step => step.stage === 'out_for_delivery')?.clock ?? null;
  const product = typeof data.roadProduct === 'string' ? data.roadProduct.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  return { status: stage ? languageStageStatus(stage) : 'unknown', current_stage: stage ?? 'unknown',
    current_stage_source: stage ? 'carrier_map' : 'none', last_status_text: newest?.description ?? data.roadStatusFilter,
    // The clocks come without a zone, so they stay wall clocks.
    last_update: ZONED.test(changed) ? changed : null, last_update_local: changed,
    ...(data.roadStatusFilter === 'DELIVERED' ? { expected_delivery: null } : estimateOf(data, round)),
    ...(product ? { service_name: product } : {}), events, ...(events.length ? {} : { summary_only: true }) };
}
