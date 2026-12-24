/**
 * WTO Logistics' (華信物流) track endpoint, the one its waybill page's map asks:
 * `POST /Kuaidi/QueryTrackWithLatLng` with `f-orderno`. It answers a JSON array of rows, newest
 * first. Each names the waybill (`sWtoOrderNo`) and the China Post number the parcel travels under
 * on the mainland (`sEmsOrderNo`), with the wording, sometimes a place, and an epoch instant. A
 * number it does not hold gets an empty array.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { statusMap, wtoStage } from './status.js';

export const PROVIDER = 'WTO Logistics';
export const WTO_MAX_BYTES = 1_000_000;
// The instants are written as Beijing time on the page; Taipei's clock is the same.
const ZONE = 'Asia/Shanghai';
// Waybills seen are CHNWTO and the parcel's China Post number. The lookup takes other references
// too, the China Post number among them, so only this prefix is the carrier's own.
const NUMBER = /^CHNWTO[0-9A-Z]{8,20}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// Scans after 2010 and before 2100: anything else is a changed reply.
const EARLIEST = Date.UTC(2010, 0, 1), LATEST = Date.UTC(2100, 0, 1);
const MAX_ROWS = 500;
// The postman or collector and their phone after the wording, as ",投递员:…".
const STAFF = /\s*[,，]\s*(?:投递员|揽投员|揽收员|派件员|快递员)[\s\S]*$/u;
const PARTNER = /^[A-Z0-9]{8,40}$/;

/** CHNWTO and eight to twenty letters or digits. */
export function normalizeWtoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'WTO Logistics waybills start CHNWTO');
  return number;
}

/** The endpoint's JSON, or the failure a page in its place stands for. */
export function wtoJson(text: string): unknown {
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'WTO Logistics answered with a browser check');
    throw new SchemaError(PROVIDER, 'WTO Logistics returned an invalid reply');
  }
}

/** An `/Date(ms)/` stamp as epoch milliseconds, or undefined when it is anything else. */
function millis(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^\/Date\((\d{12,14})(?:[+-]\d{4})?\)\/$/.exec(value) : null;
  const ms = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(ms) && ms >= EARLIEST && ms < LATEST ? ms : undefined;
}

/** The row's place: its address, as "浙江, 杭州市", else the first place its wording brackets. */
function place(address: unknown, description: string): string | undefined {
  const parts = typeof address === 'string' ? textFromHtml(address, 120).split(/[,，]/).map((part) => part.trim()).filter(Boolean) : [];
  if (parts.length) return parts.join(', ');
  return /【([^】]{1,40})】/u.exec(description)?.[1]?.trim() || undefined;
}

/**
 * The rows the endpoint gives for one waybill. Every row must name the whole waybill asked; the
 * operator's name and phone and the map point beside its wording are not read.
 */
export function parseWto(body: unknown, raw: string): CarrierResult {
  const number = normalizeWtoNumber(raw);
  if (!Array.isArray(body)) throw new SchemaError(PROVIDER, 'WTO Logistics returned an invalid reply');
  if (!body.length) throw new NotFoundError(PROVIDER);
  if (body.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'WTO Logistics returned an invalid history');
  const events: { millis: number; event: CarrierEvent }[] = [], seen = new Set<string>(), partners = new Set<string>();
  const sentences = new Map<CarrierEvent, string>();
  for (const row of body as unknown[]) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new SchemaError(PROVIDER, 'WTO Logistics returned an invalid history row');
    const { sWtoOrderNo, sEmsOrderNo, sDesc, sAddr, dCreateTime } = row as Record<string, unknown>;
    if (typeof sWtoOrderNo !== 'string' || normalizeTrackingNumber(sWtoOrderNo) !== number) {
      throw new SchemaError(PROVIDER, 'WTO Logistics returned another waybill');
    }
    const ms = millis(dCreateTime);
    const sentence = typeof sDesc === 'string' ? textFromHtml(sDesc, 300) : '';
    const description = sentence.replace(STAFF, '').trim();
    if (ms === undefined || !description) throw new SchemaError(PROVIDER, 'WTO Logistics returned an invalid scan');
    if (typeof sEmsOrderNo === 'string' && sEmsOrderNo.trim()) partners.add(normalizeTrackingNumber(sEmsOrderNo));
    const location = place(sAddr, description), staged = wtoStage(description);
    const event: CarrierEvent = { time: DateTime.fromMillis(Math.floor(ms / 1000) * 1000, { zone: ZONE }).toISO({ suppressMilliseconds: true })!,
      description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); events.push({ millis: ms, event }); sentences.set(event, sentence); }
  }
  // Newest first; rows at the same instant keep the endpoint's order.
  const sorted = events.sort((a, b) => b.millis - a.millis).map(({ event }) => event);
  const newest = sorted[0]!;
  const lead = leadingScan(sorted, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // The China Post number, when every row names the same one. No adapter here tracks China Post's
  // domestic numbers of this shape, so the operator stays unnamed.
  const [partner] = partners;
  const handoff = partners.size === 1 && partner !== number && PARTNER.test(partner!) ? { delivery_tracking_number: partner! } : {};
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(stage === 'delivered' ? { delivered_at: lead!.time! } : {}),
    ...handoff,
    ...relayedFields(sorted, stage, (event) => sentences.get(event)),
    events: sorted.slice(0, 200),
  };
}
