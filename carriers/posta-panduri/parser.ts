/**
 * Poșta Panduri's tracker, LivrariOnline's tracking page at static.livrarionline.ro/Tracking. The server
 * renders an AWB's page: the AWB in a heading, its service, destination, weight and courier ("Companie de
 * curierat"), a progress rail, then two tables of Oras / Stare / Data rows: "Stare", the current status,
 * and "Istoric", the scans before it, newest first. A date is a Romanian long date and a time on the
 * tracker's clock. An AWB the tracker does not hold gets HTTP 200 and "AWB-ul … nu se regaseste in sistem."
 *
 * The tracker serves every courier booked through LivrariOnline and names the courier on the page.
 */
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';

export const PROVIDER = 'Poșta Panduri';
// The not-found page is about 80 kilobytes; a page with a long history is a little more.
export const PANDURI_MAX_BYTES = 1024 * 1024;
const MAX_SCANS = 200;
// LivrariOnline publishes no layout, and serves several couriers' AWBs: 4 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,30}$/;
const MONTHS: Readonly<Record<string, number>> = {
  ianuarie: 1, februarie: 2, martie: 3, aprilie: 4, mai: 5, iunie: 6,
  iulie: 7, august: 8, septembrie: 9, octombrie: 10, noiembrie: 11, decembrie: 12,
};
// "marți, 14 noiembrie 2023", read without diacritics, and "12:11".
const LONG_DATE = /\b(\d{1,2})\s+([a-z]+)\s+(\d{4})\b/;
const CLOCK = /\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenges\.cloudflare\.com\/cdn-cgi\/challenge/i;

/**
 * LivrariOnline's wordings, read without diacritics, in the order they are tried: a failed delivery or a
 * return before a delivery, and a parcel collected by its recipient before one collected from a sender.
 */
const WORDING_STAGES: readonly (readonly [RegExp, Stage])[] = [
  [/\banulat/, 'exception'],
  [/\bretur|\breturnat|\bexpeditor\b/, 'returned'],
  [/\bnelivrat|\bavizat|\brefuz|\babsent|\besuat|\bincercare|\bnu a putut/, 'failed_attempt'],
  [/\b(?:ridicat|preluat)a? de (?:catre )?client|\blivrat/, 'delivered'],
  [/\b(?:predat|depus|introdus)a? in (?:pachetomat|locker|statia)|\basteapta ridicare/, 'ready_for_pickup'],
  [/\b(?:in|pentru) livrare\b|\bin curs de livrare\b/, 'out_for_delivery'],
  [/\bdatele livrarii\b|\bin lucru\b|\binregistrat/, 'registered'],
  [/\b(?:preluat|ridicat)a? (?:de curier )?de la (?:comerciant|expeditor)/, 'accepted'],
  [/\bhub\b|\bdepozit\b|\btranzit\b|\bsortare\b/, 'in_transit'],
];

const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const own = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** The stage a LivrariOnline wording names, or undefined when it names none the adapter knows. */
export function panduriStage(wording: string): Stage | undefined {
  const words = plain(wording);
  return WORDING_STAGES.find(([pattern]) => pattern.test(words))?.[1];
}

/** LivrariOnline's scans are wordings without codes. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => panduriStage(wording), gaps: [] };

/** An AWB as the tracker takes it, upper case and without spaces. */
export function normalizePanduriNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? own(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} AWBs are 4 to 30 letters and digits`);
  return number;
}

/** A Romanian long date, "marți, 14 noiembrie 2023", as an ISO date, or null when the text holds none. */
function longDate(text: string): string | null {
  const match = LONG_DATE.exec(plain(text));
  const month = match ? MONTHS[match[2]!] : undefined;
  if (!match || !month) return null;
  const [day, year] = [Number(match[1]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** A Data cell's wall clock: its date, then its time when it has one. An empty cell has none. */
function wallClock(cell: Cheerio<AnyNode>): string | undefined {
  const written = clean(cell.text(), 120);
  if (!written) return undefined;
  const date = longDate(written);
  if (!date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan date`);
  const clock = CLOCK.exec(written.slice(written.search(/\d{4}/) + 4));
  if (!clock) return date;
  const [hour, minute, second] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** A town as the page shows it, capitalized: "cluj-napoca" is Cluj-Napoca. */
function town(text: string): string {
  return clean(text, 80).toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_all, before: string, letter: string) => before + letter.toUpperCase());
}

/** The value after a muted label in the page's head, such as "Companie de curierat:". */
function headValue($: CheerioAPI, label: RegExp): string {
  const head = $('#tracking-head .head').filter((_index, element) => label.test(plain($(element).text()))).first();
  return clean(head.find('strong').first().text(), 200);
}

/**
 * The destination in the page's head, "Pachetomat <name> - <town> | <street>, <town>, jud. <county>": a locker's name and
 * address, or the recipient's own address.
 */
function destination($: CheerioAPI): string {
  return headValue($, /^destinatie/).replace(/\s*\|\s*/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
}

/** The rows of a table holder, each a scan: its town, its wording and its wall clock. */
function rows($: CheerioAPI, holder: string): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  $(`${holder} tr`).each((_index, row) => {
    const cells = $(row);
    const status = cells.find('td[data-title="Stare"]');
    if (!status.length) return;
    // The status is the cell's first paragraph or small; a second one can name the courier and their phone.
    const wording = clean((status.find('p, small').first().text() || status.text()), 300);
    if (!wording) return;
    const local_time = wallClock(cells.find('td[data-title="Data"]'));
    const location = town(cells.find('td[data-title="Oras"]').text());
    const stage = panduriStage(wording);
    events.push({ ...(local_time ? { local_time } : {}), description: wording, ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  });
  return events;
}

/** A weight in kilograms, "2 Kg / 1 colet", or undefined. */
function weight(text: string): number | undefined {
  const match = /(\d+(?:[.,]\d+)?)\s*kg\b/i.exec(text);
  const kilograms = match ? Number(match[1]!.replace(',', '.')) : NaN;
  return Number.isFinite(kilograms) && kilograms > 0 && kilograms < 10_000 ? kilograms : undefined;
}

/**
 * The tracker's page for one AWB: the current status and the scans before it, newest first and once each,
 * staged by their wording, and the parcel's stage by the newest staged scan. The not-found message for the
 * AWB is not found; a page for another AWB is inconclusive.
 */
export function parsePanduriPage(body: string, raw: string): CarrierResult {
  const number = normalizePanduriNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const $ = load(body);
  const found = $('#holder-stare, #holder-istoric').length > 0;
  if (!found) {
    const alert = $('#tracking-head .alert').first();
    if (alert.length && /nu se regaseste in sistem/.test(plain(alert.text()))) {
      if (own(alert.text()).includes(number)) throw new NotFoundError(PROVIDER);
      throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another AWB`);
    }
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an AWB`);
  }

  // The AWB is the head's heading, and starts the page's title.
  const heading = own($('#tracking-head h2').first().text()) || own($('title').first().text().split(/\s-/)[0] ?? '');
  if (!heading) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its AWB`);
  if (heading !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another AWB`);

  const scans = [...rows($, '#holder-stare'), ...rows($, '#holder-istoric')];
  if (scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many scans`);
  const seen = new Set<string>();
  const events = scans.filter((event) => {
    const key = JSON.stringify([event.local_time ?? '', plain(event.description!)]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // Newest first: the current status, then the history as the page lists it; the sort keeps that order within a minute.
  events.sort((a, b) => (b.local_time ?? '').localeCompare(a.local_time ?? ''));
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const service = clean($('#tracking-head h4').first().text(), 120);
  const courier = headValue($, /^companie de curierat/);
  const partner = courier ? carrierIdFromName(courier) : undefined;
  const eta = longDate(headValue($, /^estimare livrare/));
  const kilograms = weight(headValue($, /^greutate/));
  // The destination is a locker or the recipient's own address; the directions and the phone beside it are the locker's and the courier company's.
  const to = destination($);
  const locker = /^(?:pachetomat|locker|statia)\b/.test(plain(to));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: eta,
    ...(to && locker && stage === 'ready_for_pickup' ? { pickup_point: to } : {}),
    ...(to && !locker ? { receiver_address: to } : {}),
    ...(service ? { service_name: service } : {}),
    ...(kilograms ? { weight_kg: kilograms } : {}),
    // LivrariOnline also carries other couriers' parcels, and names the courier.
    ...(partner && partner !== 'posta-panduri' ? { delivery_carrier: partner } : {}),
    events,
  };
}
