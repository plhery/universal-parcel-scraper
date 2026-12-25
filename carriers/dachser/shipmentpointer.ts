/**
 * Dachser's shipmentpointer: the public page that finds a consignment anywhere in its European
 * network by the SSCC on its label.
 *
 * It is an Apache Wicket page behind a documented direct link. The first request answers a form
 * the browser fills in by itself; the session that form opens then reads the consignment.
 */
import { isValidSscc } from '../../core/detection/index.js';
import { IndeterminateError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { countryCode, countryTimeZone, zonedTime } from '../../core/time/index.js';
import { load } from '../../core/transport/html.js';
import { cleanScalar, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { pointerStage, pointerStatus } from './status.js';

const ORIGIN = 'https://elogistics.dachser.com';
const PROVIDER = 'Dachser';
const MAX_BYTES = 500_000;
const NOT_FOUND = /\bNo consignments have been found\b/;
/** The browser details the first page's script posts; the server only wants the form back. */
const BROWSER_INFO = { navigatorAppName: 'Netscape', navigatorCookieEnabled: 'true', navigatorLanguage: 'en',
  utcOffset: '1', screenWidth: '1440', screenHeight: '900', browserWidth: '1400', browserHeight: '800' };

/** The SSCC a number is, with the `00` its barcode starts with, or null. */
export function dachserSscc(raw: unknown): string | null {
  const digits = cleanScalar(raw, 64).replace(/[\s().-]/g, '');
  const sscc = /^\d{18}$/.test(digits) ? `00${digits}` : digits;
  return /^00\d{18}$/.test(sscc) && isValidSscc(sscc) ? sscc : null;
}

/** The direct link Dachser documents for an SSCC (`c=18`). The German page writes its dates `dd.MM.yyyy`. */
export const shipmentpointerUrl = (sscc: string): string => `${ORIGIN}/shpdl/?${new URLSearchParams({ l: 'de_DE', c: '18', n: sscc })}`;

/** "Dachser Angers (Angers, France)", or a depot of its Spanish company, "LOGRONO (DACHSER, Logrono)". */
function depot(raw: string): { location: string; country: string | null } {
  const inside = /\(([^()]+)\)\s*$/.exec(raw)?.[1]!.split(',').map((part) => part.trim()).filter((part) => part && !/^dachser$/i.test(part)) ?? [];
  const country = inside.length > 1 ? countryCode(inside.at(-1)) : null;
  return { location: inside.join(', ') || raw.replace(/^dachser\s+/i, ''), country };
}

export function parseShipmentpointer(html: string): CarrierResult {
  const $ = load(html);
  const text = (value: string): string => value.replace(/\s+/g, ' ').trim();
  const fields = new Map<string, string>();
  $('.title').each((_, element) => {
    const label = text($(element).text()).toLowerCase();
    if (!fields.has(label)) fields.set(label, text($(element).next().text()));
  });
  if (!fields.size && NOT_FOUND.test(text($('.message').text()))) throw new NotFoundError(PROVIDER);
  // The search is an exact one for the label asked. A consignment may have several.
  if (!/\d{18}/.test(fields.get('nve/sscc') ?? '')) throw new SchemaError(PROVIDER, 'Dachser returned a page without a consignment');

  const heading = [...fields.keys()].find((label) => /^status(?: \(|$)/.test(label)) ?? '';
  const wording = text($('.current-status .align-middle').not('.imgContent').first().text());
  const code = /\/img\/([a-z_]+?)(?:-ver-\d+)?\.(?:png|svg|gif)/i.exec($('.current-status img').attr('src') ?? '')?.[1]!.toLowerCase() ?? '';
  const via = depot(fields.get('via') ?? '');
  const clock = /\((\d{2}\.\d{2}\.\d{4} \d{2}:\d{2})\)/.exec(heading)?.[1];
  if (heading.includes('(') && !clock) throw new SchemaError(PROVIDER, 'Dachser changed its date format');
  const zone = countryTimeZone(via.country) ?? 'Europe/Berlin';
  const time = clock ? zonedTime(clock, 'dd.MM.yyyy HH:mm', zone)?.iso ?? null : null;
  const stage = pointerStage(code, wording);
  const signer = stage === 'delivered' ? fields.get('info') ?? '' : '';
  const kilograms = /^([\d.]+(?:,\d+)?) kg$/i.exec(fields.get('weight') ?? '')?.[1]!.replaceAll('.', '').replace(',', '.');
  const consignment = /^\d{6,20}$/.exec(fields.get('consignment number') ?? '')?.[0];
  return {
    status: pointerStatus(stage),
    current_stage: stage,
    last_status_text: wording || null,
    last_update: time,
    expected_delivery: null,
    timezone: zone,
    summary_only: true,
    ...(stage === 'delivered' && time ? { delivered_at: time } : {}),
    ...(/\p{L}/u.test(signer) ? { signed_by: signer.slice(0, 120) } : {}),
    ...(kilograms && Number(kilograms) > 0 ? { weight_kg: Number(kilograms) } : {}),
    ...(consignment ? { shipment_number: consignment } : {}),
    events: time && wording ? [{ time, location: via.location, description: wording, stage, ...(code ? { provider_code: code } : {}) }] : [],
  };
}

export interface ShipmentpointerOptions {
  signal: AbortSignal;
  remainingMs: () => number;
  fetcher?: typeof fetch | undefined;
  userAgent?: string | undefined;
}

export async function fetchShipmentpointer(sscc: string, { signal, remainingMs, fetcher, userAgent }: ShipmentpointerOptions): Promise<CarrierResult> {
  const cookies = new Map<string, string>();
  const read = async (url: string, body?: URLSearchParams) => {
    signal.throwIfAborted();
    const { response, bytes } = await fetchBounded(url, {
      method: body ? 'POST' : 'GET', signal, ...(body ? { body } : {}),
      headers: { Accept: 'text/html', 'Accept-Language': 'en', 'User-Agent': userAgentOf(userAgent),
        ...(cookies.size ? { Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}) },
    }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(remainingMs())), maxBytes: MAX_BYTES, redirect: 'manual', allowHttpStatuses: [302], ...(fetcher ? { fetcher } : {}) });
    for (const header of response.headers.getSetCookie()) {
      const pair = /^([\w.-]{1,64})=([\w.:!+/=-]{1,512})(?:;|$)/.exec(header);
      if (pair) cookies.set(pair[1]!, pair[2]!);
    }
    return { status: response.status, html: decodeText(bytes) };
  };
  const link = shipmentpointerUrl(sscc);
  const page = async () => {
    const { status, html } = await read(link);
    if (status !== 200) throw new TransportError(PROVIDER, 'Dachser moved its shipment search', { status });
    return html;
  };
  let html = await page();
  const action = browserInfoForm(html);
  if (action) {
    if (!cookies.size) throw new IndeterminateError(PROVIDER, 'Dachser did not open an anonymous session', { reason: 'session_rejected' });
    await read(action, new URLSearchParams(BROWSER_INFO));
    html = await page();
    if (browserInfoForm(html)) throw new IndeterminateError(PROVIDER, 'Dachser kept asking for the browser’s details', { reason: 'session_rejected' });
  }
  return parseShipmentpointer(html);
}

/** Where the first page's own form goes, on Dachser's site only, or null on a page that has none. */
function browserInfoForm(html: string): string | null {
  const action = /<form\b[^>]*\baction="(\.\/wicket\/page\?[\w.-]*postback[\w.-]*)"/.exec(html)?.[1];
  return action ? new URL(action, `${ORIGIN}/shpdl/`).href : null;
}
