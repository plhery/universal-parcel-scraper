import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { postaBezHranicReference } from './number.js';
import { postaBezHranicStage } from './status.js';

export const PROVIDER = 'posta-bez-hranic';
export const POSTA_BEZ_HRANIC_TRACKER = 'https://tracking.postabezhranic.cz/';
export const POSTA_BEZ_HRANIC_MAX_BYTES = 512 * 1024;

/** The tracker's page for a package number, which its form redirects to. */
export const postaBezHranicDetailUrl = (number: string): string => `${POSTA_BEZ_HRANIC_TRACKER}detail-${encodeURIComponent(number)}`;

export function normalizePostaBezHranicNumber(raw: string): string {
  const number = postaBezHranicReference(raw);
  if (!number) throw new InvalidInputError(PROVIDER, 'Pošta bez hranic needs a package number such as 1234-ABC12345: the client number, a hyphen and the reference');
  return number;
}

// The delivering carriers the page names whose trackers look up the number it gives them whole.
// DHL, DPD and SmartPosti stand for several national networks, so the page's name alone does not pick one.
const DELIVERY_CARRIERS: readonly (readonly [RegExp, string])[] = [
  [/^Speedy\b/i, 'speedy'],
  [/^Österreichische Post\b/i, 'austrian-post'],
  [/^Zásilkovna\b/i, 'packeta'],
];

const NOT_FOUND = /either the package doesn[’']t exist or You[’']ve typed invalid package number/;
const CHALLENGE = /captcha|cf-chl|challenge-platform|Just a moment|Attention Required|Access denied|verify you are human/i;

// The value beside a label in the package box: "Package number:", "Delivered by:", "Tracking number DHL".
function field(html: string, label: RegExp): { label: string; value: string } | undefined {
  const pattern = new RegExp(`<div class="col-12[^"]*col-sm-6[^"]*">\\s*(${label.source})\\s*</div>\\s*<div class="col-12[^"]*col-sm-6[^"]*">([^<]{0,200})</div>`, 'i');
  const match = pattern.exec(html);
  return match ? { label: textFromHtml(match[1]), value: textFromHtml(match[2]) } : undefined;
}

// d.m.yyyy hh:mm, the wall clock of the delivering carrier's scan; the page states no zone.
function wallClock(value: string): string {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4}) ([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  const day = match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
  if (!match || !day) throw new SchemaError(PROVIDER, 'Pošta bez hranic returned an invalid scan clock');
  return `${day}T${match[4]!.padStart(2, '0')}:${match[5]}:00`;
}

function events(html: string): CarrierEvent[] {
  const rows = html.split('<div class="row py-2 delivery-detail-row">').slice(1);
  if (rows.length > 500) throw new SchemaError(PROVIDER, 'Pošta bez hranic returned too many scans');
  const seen = new Set<string>();
  const out: CarrierEvent[] = [];
  for (const row of rows) {
    const match = /^\s*<div class="col-12 col-sm-8">\s*<div class="">([^<]{0,500})<\/div>\s*<div class="delivery-detail-row-brd py-2">([^<]{0,40})<\/div>\s*<\/div>\s*<div class="col-12 col-sm-4">\s*<div class="delivery-detail-row-brd2">[^<]{0,500}<\/div>\s*<div class="delivery-detail-row-brd2 py-2">([^<]{0,500})<\/div>/.exec(row);
    if (!match) throw new SchemaError(PROVIDER, 'Pošta bez hranic returned an unreadable scan');
    const description = textFromHtml(match[1]), area = textFromHtml(match[3]);
    if (!description) throw new SchemaError(PROVIDER, 'Pošta bez hranic returned a scan without a wording');
    const staged = postaBezHranicStage(null, description);
    const event: CarrierEvent = { local_time: wallClock(textFromHtml(match[2])), description,
      ...(area && !/^Area unknown$/i.test(area) ? { location: area } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); out.push(event); }
  }
  // The page lists the newest scan first; keep that order, newest first.
  return out.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
}

export function parsePostaBezHranic(html: string, raw: string): CarrierResult {
  const number = normalizePostaBezHranicNumber(raw);
  if (typeof html !== 'string' || !html.includes('/netteStyle/packageTracking/')) {
    if (typeof html === 'string' && CHALLENGE.test(html)) throw new ChallengeError(PROVIDER, 'Pošta bez hranic answered with a verification page');
    throw new SchemaError(PROVIDER, 'Pošta bez hranic answered with a page that is not its tracker');
  }
  // The page's forms post back to its own address, which names the number asked.
  const action = /<form action="https:\/\/tracking\.postabezhranic\.cz\/detail-([^"?#]{1,40})"/.exec(html)?.[1];
  const asked = action ? postaBezHranicReference(decodeURIComponent(action)) : undefined;
  if (asked !== number) throw new SchemaError(PROVIDER, 'Pošta bez hranic answered for another number');
  if (html.includes('id="header404"')) {
    if (NOT_FOUND.test(html) && !html.includes('id="package-info-header"')) throw new NotFoundError(PROVIDER, 'Pošta bez hranic has no package under this number');
    throw new SchemaError(PROVIDER, 'Pošta bez hranic returned a mixed error page');
  }
  const header = /<h1 id="package-info-header"[^>]*>([^<]{1,300})<\/h1>/.exec(html);
  const own = field(html, /Package number:/);
  if (!header || !own || postaBezHranicReference(own.value) !== number) {
    throw new SchemaError(PROVIDER, 'Pošta bez hranic returned a page without the package asked');
  }
  const heading = textFromHtml(header[1]);
  const code = /\/trackimages\/(\d{1,3})_[a-z]+\.json"/.exec(html)?.[1] ?? null;
  const history = events(html);

  const weightText = field(html, /Package weight:/)?.value;
  const weight = weightText ? /^(\d{1,6}(?:\.\d{1,3})?)\s*kg$/i.exec(weightText)?.[1] : undefined;
  const town = field(html, /Target city:/)?.value ?? '';
  const deliveredBy = field(html, /Delivered by:/)?.value ?? '';
  const partnerText = field(html, /Tracking number(?: [^<]{0,40})?/)?.value.replace(/\s/g, '').toUpperCase() ?? '';
  const partner = /^[A-Z0-9]{4,40}$/.test(partnerText) ? partnerText : undefined;
  const deliveryCarrier = partner ? DELIVERY_CARRIERS.find(([name]) => name.test(deliveredBy))?.[1] : undefined;

  if (history.length === 0) {
    throw new NoHistoryError(PROVIDER, 'Pošta bez hranic shows a status without dated scans', {
      reason: 'listed', deliveryCarrier, deliveryTrackingNumber: partner });
  }
  const newest = history[0]!;
  const staged = postaBezHranicStage(code, heading);
  const stage = staged?.stage ?? (newest.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged?.source ?? newest.stage_source } : {}),
    ...(code ? { provider_code: code } : {}),
    last_status_text: heading,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(/\p{L}/u.test(town) && !history.some((event) => event.location === town) ? { receiver_address: town } : {}),
    ...(weight ? { weight_kg: Number(weight) } : {}),
    ...(deliveryCarrier ? { delivery_carrier: deliveryCarrier } : {}),
    ...(partner ? { delivery_tracking_number: partner } : {}),
    events: history,
  };
}
