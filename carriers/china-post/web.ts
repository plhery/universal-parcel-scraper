import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, InputRequiredError, NoHistoryError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { roundCourierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { TrawlScrapeResponse } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { chinaPostHandover, chinaPostPreviewDestination, chinaPostPreviewPlace, sentAbroad } from './details.js';
import { chinaClock, chinaPostDescription, PROVIDER } from './parser.js';
import { chinaPostEnglish, chinaPostPreviewLabel, chinaPostReturning, chinaPostStandingLabel, chinaPostStatus } from './status.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';

export const CHINA_POST_WEB = 'https://www.ems.com.cn/queryList';
export const CHINA_POST_WEB_FLAG = 'https://www.ems.com.cn/ems-web/trackTestQuery/getLogisticsTestFlag';
export const CHINA_POST_WEB_TRACE = 'https://www.ems.com.cn/ems-web/mailTrack/queryTrack';

/** Read the helper's identity-bound guest preview. */
export function parseChinaPostWebPreview(page: TrawlScrapeResponse, number: string): CarrierResult {
  const entries = page.capturedResponses.filter(row => [CHINA_POST_WEB_FLAG, CHINA_POST_WEB_TRACE].includes(row.url));
  const entry = entries.at(-1);
  if (!entry || entries.length > 10) throw new ChallengeError(PROVIDER, 'China Post returned no verified guest preview');
  if (entry.trackingNumberSubmitted !== number) throw new SchemaError(PROVIDER, 'China Post browser request did not match the shipment');
  if (entry.status === 429) {
    throw new RateLimitedError(PROVIDER, retryAfterMs(entry.headers['retry-after']));
  }
  if ([401, 403, 405, 412].includes(entry.status)) throw new ChallengeError(PROVIDER, 'China Post refused the guest preview');
  if (entry.status >= 500) throw new UpstreamHttpError(PROVIDER, entry.status);
  if (entry.status !== 200) throw new TransportError(PROVIDER, 'China Post guest preview is unavailable', { status: entry.status });
  if (entry.error === 'invalid-json') throw new SchemaError(PROVIDER, 'China Post returned invalid guest preview JSON');
  if (entry.error || entry.truncated || entry.base64Encoded || entry.body === null || Buffer.byteLength(entry.body) > 1_000_000) {
    throw new TransportError(PROVIDER, 'China Post returned an incomplete guest preview');
  }
  let payload: unknown;
  try { payload = JSON.parse(entry.body); } catch { throw new SchemaError(PROVIDER, 'China Post returned invalid guest preview JSON'); }
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, 'China Post returned an invalid guest preview');
  if (!payload.success) {
    if (payload.reason === 'rate_limit') throw new RateLimitedError(PROVIDER);
    if (payload.reason === 'phone') throw new InputRequiredError(PROVIDER, 'recipient verification', 'China Post asks for contact phone verification');
    if (payload.reason === 'empty') throw new NoHistoryError(PROVIDER, 'China Post has no guest tracking information for this number');
    if (payload.reason === 'verification') throw new ChallengeError(PROVIDER, 'China Post refused the character verification');
    throw new IndeterminateError(PROVIDER, 'China Post did not open the guest preview');
  }
  if (entry.url !== CHINA_POST_WEB_TRACE) throw new ChallengeError(PROVIDER, 'China Post verification returned no tracking preview');
  if (payload.match !== true || !Array.isArray(payload.scans) || payload.scans.length > 100) {
    throw new SchemaError(PROVIDER, 'China Post guest preview did not match the shipment');
  }
  if (!payload.scans.length) throw new NoHistoryError(PROVIDER, 'China Post returned no guest scans');
  const scans: readonly unknown[] = payload.scans;
  const events: CarrierEvent[] = [];
  // Each scan's state label, or the one its text or code gives, which stages it; the event shows its English.
  const labels: string[] = [];
  let destination: string | undefined;
  for (const scan of [...scans].reverse()) {
    if (!isRecord(scan) || scan.number !== number || typeof scan.time !== 'string'
      || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(scan.time)
      || typeof scan.code !== 'string' || !/^[A-Z0-9_]{0,20}$/.test(scan.code) || typeof scan.state !== 'string') {
      throw new SchemaError(PROVIDER, 'China Post returned an invalid guest scan');
    }
    const date = DateTime.fromISO(scan.time.replace(' ', 'T'), { zone: 'UTC' });
    const [text, city, receiver] = [scan.text, scan.city, scan.receiver].map(value => typeof value === 'string' ? value.trim() : '') as [string, string, string];
    const label = chinaPostStandingLabel(chinaPostDescription('', scan.state), text);
    if (!date.isValid || !label) throw new SchemaError(PROVIDER, 'China Post returned an unreadable guest scan');
    // A processing centre's scan on the way back to the sender keeps the label that says so.
    const description = chinaPostReturning(scan.code, label) ? label : chinaPostPreviewLabel(scan.code, text) ?? label;
    const stage = chinaPostStatus(scan.code, description)?.stage;
    labels.push(description);
    destination ??= chinaPostPreviewDestination(receiver);
    const location = chinaPostPreviewPlace(city, text, stage === 'delivered' || stage === 'out_for_delivery', destination);
    // The preview dates the destination post's scans on China's clock too: on its own,
    // a delivery or a round out for delivery would fall after the preview showed it.
    // Midnight sharp is a line's day without an hour.
    const clock = / 00:00(?::00)?$/.test(scan.time) ? { local_time: date.toFormat('yyyy-MM-dd') } : chinaClock(date.toFormat("yyyy-MM-dd'T'HH:mm:ss"));
    events.push({ ...clock, description: chinaPostEnglish(description) ?? description,
      ...(text ? { original_description: text } : {}), ...(location ? { location } : {}),
      ...(scan.code ? { provider_code: scan.code } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  const current = chinaPostStatus(events[0]!.provider_code ?? '', labels[0]!);
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: events[0]!.description, last_update: events[0]!.time ?? null, last_update_local: events[0]!.local_time,
    ...(destination ? { destination_country: destination } : {}),
    ...(sentAbroad(number) || events.some((event) => event.stage === 'returned') ? {} : roundCourierFields(events)),
    ...chinaPostHandover(current?.stage, events.map((event) => ({ ...event, text: event.original_description ?? '' }))),
    history_truncated: true, events };
}
