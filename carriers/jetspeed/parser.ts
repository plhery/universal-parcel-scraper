import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { jetspeedPlace } from './place.js';
import { jetspeedRowStage } from './status.js';
import { onlyPlannedDelivery, withoutPlannedDelivery } from '../../core/result/written.js';

export const PROVIDER = 'jetspeed';
export const JETSPEED_ORIGIN = 'https://www.jetspeed-express.com';
export const JETSPEED_MAX_BYTES = 512 * 1024;
// One number: the tracker reads a semicolon as a list of several.
export const JETSPEED_NUMBER = /^[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) ([0-2]\d:[0-5]\d:[0-5]\d)$/;
// The tracker writes every row on its own clock in Shenzhen, wherever the scan was, as Quick Fort's
// tracker on the same platform does on Hong Kong's.
export const JETSPEED_ZONE = 'Asia/Shanghai';
// The site's error page for a number its tracker holds no order for.
const NO_ORDER = '未查询到对应订单，请确认您输入的单号无误。';

/** A forwarder whose site runs JETSPEED's tracker, writing the same rows on its own clock. */
export interface JetspeedSite {
  /** The carrier id the answers are filed under. */
  readonly provider: string;
  readonly name: string;
  readonly origin: string;
  /** The clock the tracker writes every row on, wherever the scan was. */
  readonly zone: string;
}

export const JETSPEED_SITE: JetspeedSite = { provider: PROVIDER, name: 'JETSPEED', origin: JETSPEED_ORIGIN, zone: JETSPEED_ZONE };

/** The tracker's page for one number, which carries it in its path. */
export function jetspeedUrl(number: string, site: JetspeedSite = JETSPEED_SITE): string {
  return `${site.origin}/search_kuai_di/search/orderid/${encodeURIComponent(number)}`;
}

const text = (value: string) => value.replace(/\s+/g, ' ').trim();

export { jetspeedPlace } from './place.js';

const DESTINATION = /^Shipment arrived at the (\S.{0,80}) destination processing facility\.$/;

/** The country a destination facility's row ends its place with, as a code or a name: "FR", "ALL UNITED KINGDOM", "Girona ES". */
function facilityCountry(description: string): string | undefined {
  const words = DESTINATION.exec(description)?.[1]?.split(' ') ?? [];
  return words.map((_, at) => words.slice(at).join(' ')).filter((name) => name === name.toUpperCase())
    .map(countryCode).find(Boolean) ?? undefined;
}

/**
 * The tracker's server-rendered answer for `number`. Its rows carry wall clocks without a zone, all
 * on the tracker's clock: each keeps its wall clock and is dated on that clock, and keeps the place
 * its wording names. The delivery round and the delivery are the plan's, held back as written ahead
 * (`withoutPlannedDelivery`).
 */
export function parseJetspeedPage(html: string, number: string, site: JetspeedSite = JETSPEED_SITE): CarrierResult {
  const { provider, name, zone } = site;
  const $ = load(html);
  const result = $('#result .main-content');
  if (result.length !== 1) {
    if ($('title').text().trim() === '温馨提示' && text($('.system-message.error h1').text()) === NO_ORDER) throw new NotFoundError(provider);
    if (/cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i.test(html)) {
      throw new ChallengeError(provider, `${name} requires verification`);
    }
    throw new SchemaError(provider, `Missing ${name} tracking results`);
  }
  const label = result.find('p').filter((_, element) => text($(element).text()).startsWith('单号：')).first();
  const shown = text(label.find('strong').first().text()).toUpperCase();
  if (!label.length) throw new SchemaError(provider, `${name} named no number`);
  if (shown !== number) throw new IndeterminateError(provider, `${name} answered for another number`);

  const events: CarrierEvent[] = [];
  for (const item of result.find('.timeline .timeline-item').toArray()) {
    const clock = CLOCK.exec(text($(item).children('.time').text()));
    const description = text($(item).children('.context').text());
    if (!clock || !description) throw new SchemaError(provider, `Invalid ${name} history row`);
    const staged = jetspeedRowStage(description);
    const location = jetspeedPlace(description);
    const local = `${clock[1]}T${clock[2]}`;
    const time = isoTime(local, zone)!.iso;
    events.push({ time, local_time: local, time_zone: zone, time_zone_basis: 'carrier', description,
      ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  // The page lists rows newest first; keep that order for rows of one second.
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const { scans, ahead } = withoutPlannedDelivery(events);
  const latest = scans[0];
  if (!latest) throw ahead ? onlyPlannedDelivery(provider, name, ahead) : new NoHistoryError(provider);
  const staged = scans.map((event) => jetspeedRowStage(event.description!)).find(Boolean);
  const destination = events.map((event) => facilityCountry(event.description!)).find(Boolean);
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    ...(destination ? { destination_country: destination } : {}),
    last_status_text: latest.description, last_update: latest.time, last_update_local: latest.local_time, events: scans,
    ...(ahead ?? {}),
  };
}
