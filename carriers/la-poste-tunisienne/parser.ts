import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { isValidDhlExpressWaybill, isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { laPosteTunisienneStage } from './status.js';

export const PROVIDER = 'La Poste Tunisienne';

// "Signé par: " and a name; a dash, "client" or "destinataire" names nobody.
const SIGNATORY = /^Signé par\s*:\s*(?!(?:\P{L}*|(?:le )?(?:client|destinataire))$)(\S.*)$/iu;
const HEADINGS = ['Date', 'Pays', 'Lieu', "type d'évenement", 'Autres Informations'];
const NOT_FOUND = "Veuillez vérifier l'identifiant saisi !";
const BLOCKED = /<title>\s*(?:Request Rejected|Access Denied|Attention Required|Just a moment)|requested URL was rejected|_cf_chl_opt/i;
const CLOCK = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/;
const MAX_ROWS = 500;
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });

/** A postal S10 item, as printed or typed: the tracker shows it in capitals. */
export function laPosteTunisienneNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'La Poste Tunisienne requires a postal S10 item');
}

// The page pads its labels with no-break spaces, which `clean` folds like any other.
const text = (cell: Cheerio<AnyNode>, max: number) => clean(cell.text(), max);

/**
 * The country column names the postal union's members in English, as their
 * long names cut to fifty characters: "United States of America (the)",
 * "United Kingdom of Great Britain and Northern Irela". A partner's network
 * stands there too ("DHL"), which names no country.
 */
function countryOf(name: string): string | null {
  const plain = name.replace(/\s*\(the\)$/i, '');
  return /^United Kingdom\b/i.test(plain) ? 'GB' : countryCode(plain);
}

/**
 * Each row keeps the wall clock of the office that scanned it, in Tunisia or
 * abroad, as the postal union relays it. A country that keeps one civil time
 * dates it; the others' rows stay wall clocks.
 */
function clockOf(written: string, country: string | null): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  const [, day, month, year, hour, minute, second] = CLOCK.exec(written) ?? [];
  const wall = DateTime.fromObject({ year: Number(year), month: Number(month), day: Number(day),
    hour: Number(hour), minute: Number(minute), second: Number(second) }, { zone: 'UTC' });
  if (!day || !wall.isValid) throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned an invalid scan date');
  const local = wall.toFormat("yyyy-MM-dd'T'HH:mm:ss");
  // Tunisia's code is also Tennessee's, so a code alone names no zone for it: its name does.
  const zone = country ? countryTimeZone(country) ?? countryTimeZone(ENGLISH_REGIONS.of(country)) : null;
  const time = zone ? isoTime(local, zone) : null;
  return time ? { local_time: local, time: time.iso, time_zone: zone!, time_zone_basis: 'place' } : { local_time: local };
}

/** DHL Express carries Rapid-Poste's EMS abroad; the page links its waybill. */
function handoffOf($: CheerioAPI, table: Cheerio<AnyNode>): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  for (const link of table.find('a[href]').toArray()) {
    const href = $(link).attr('href') ?? '';
    if (!/^https?:\/\/(?:www\.)?dhl\.com\//i.test(href)) continue;
    const waybill = /[?&]AWB=(\d{10})(?:&|$)/.exec(href)?.[1];
    if (waybill && isValidDhlExpressWaybill(waybill) && text($(link), 20) === waybill) {
      return { delivery_carrier: 'dhl-express', delivery_tracking_number: waybill };
    }
  }
  return {};
}

/** The tracker's page for one item: its scans, the oldest first, or its request to check the number. */
export function parseLaPosteTunisienne(html: string, raw: string): CarrierResult {
  const number = laPosteTunisienneNumber(raw);
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'La Poste Tunisienne answered with a block page');
  const $ = load(html);
  if (!/^La Poste Tunisienne : e-suivi$/.test(clean($('title').first().text(), 100))) {
    throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned another page than its tracker');
  }
  const table = $('table[id="200"]');
  if (!table.length) {
    // The answer for an item the tracker does not hold does not repeat the number.
    if ($('p').toArray().some(element => text($(element), 100) === NOT_FOUND)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned no result table');
  }
  if (table.length !== 1) throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned several result tables');

  const rows = table.find('tr').toArray();
  const shown = /^Numéro d'envoi : ([A-Z0-9]{1,64})$/i.exec(text($(rows[0]), 200))?.[1];
  if (!shown) throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned a result without its item');
  if (normalizeTrackingNumber(shown) !== number) throw new IndeterminateError(PROVIDER, 'La Poste Tunisienne answered for another item');
  const heading = rows.findIndex(row => $(row).children('td.tabmen').length > 0);
  const headings = heading < 0 ? [] : $(rows[heading]).children('td').toArray().map(cell => text($(cell), 100));
  if (JSON.stringify(headings) !== JSON.stringify(HEADINGS) || rows.length > MAX_ROWS) {
    throw new SchemaError(PROVIDER, 'La Poste Tunisienne changed its result table');
  }

  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  const signers = new Map<CarrierEvent, string>();
  for (const row of rows.slice(heading + 1)) {
    const cells = $(row).children('td');
    if (cells.length !== 5) throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned an invalid scan row');
    const description = text(cells.eq(3), 320);
    if (!description) throw new SchemaError(PROVIDER, 'La Poste Tunisienne returned a scan without its event');
    const countryName = text(cells.eq(1), 80);
    const country = countryOf(countryName);
    const place = text(cells.eq(2), 160);
    // The last column holds a signatory, "Signé par: <name>", or a retention reason, which the adapter leaves out.
    const signer = SIGNATORY.exec(text(cells.eq(4), 200))?.[1];
    const abroad = country && country !== 'TN' ? ENGLISH_REGIONS.of(country) ?? '' : '';
    const location = [place, abroad].filter(Boolean).join(', ');
    const staged = laPosteTunisienneStage(description);
    const event: CarrierEvent = { ...clockOf(text(cells.eq(0), 40), country), description,
      ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); events.push(event); if (signer) signers.set(event, signer); }
  }
  const handoff = handoffOf($, table);
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, handoff.delivery_carrier
      ? { deliveryCarrier: handoff.delivery_carrier, deliveryTrackingNumber: handoff.delivery_tracking_number } : undefined);
  }
  // Clocks of several countries cannot be sorted against each other: the page's order stands.
  events.reverse();
  const newest = events[0]!;
  return {
    status: newest.stage ? languageStageStatus(newest.stage as Stage) : 'unknown',
    ...(newest.stage ? { current_stage: newest.stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }),
    expected_delivery: null,
    ...(newest.stage === 'delivered' && newest.time ? { delivered_at: newest.time } : {}),
    ...(newest.stage === 'delivered' && signers.has(newest) ? { signed_by: signers.get(newest)! } : {}),
    ...handoff,
    events: events.slice(0, 100),
    ...(events.length > 100 ? { history_truncated: true } : {}),
  };
}
