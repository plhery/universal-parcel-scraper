/**
 * TCE Courier's guest tracker, `https://app.tceholding.ro/tms/trackings/review?id=<ID>`, a server-rendered page of
 * its TMS (Logistiware).
 *
 * A found shipment shows a card with its ID, its codes, its origin and its destination, each place a breadcrumb that
 * starts with the country, then its events twice: in order of time and grouped by operator. Each event is a row of a
 * wall clock (`2023-10-13 14:55:49`), the status with its code (`Comanda Introdusa (101)`) and a description. An ID the
 * tracker does not hold gets an alert that names no ID.
 */
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap, tceStage } from './status.js';

export const PROVIDER = 'TCE Courier';
export const TCE_TRACKER = 'https://app.tceholding.ro/tms/trackings/review';
// A page is about 12 KB.
export const TCE_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// The tracker's IDs are the TMS's shipment numbers, digits without a leading zero.
const NUMBER = /^[1-9]\d{4,9}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const NOT_FOUND = /^Expedierea căutată nu a fost g[aă]sită!?$/u;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required)|_cf_chl_opt|cf-turnstile|captcha/i;

/** A TCE shipment ID: digits, spaces dropped. */
export function normalizeTceNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/\s+/g, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'TCE Courier shipment IDs are 5 to 10 digits');
  return number;
}

/** The tracker's address for one ID, as its search form sends it. */
export const tceTrackingUrl = (raw: string): string => `${TCE_TRACKER}?${new URLSearchParams({ id: normalizeTceNumber(raw) })}`;

/** An event's wall clock, as the page writes it. */
export function tceWallClock(text: string): string {
  const match = CLOCK.exec(clean(text, 40));
  if (!match) throw new SchemaError(PROVIDER, 'TCE Courier returned an invalid event time');
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day
    || at.getUTCHours() !== hour || at.getUTCMinutes() !== minute || at.getUTCSeconds() !== second) {
    throw new SchemaError(PROVIDER, 'TCE Courier returned an invalid event time');
  }
  return at.toISOString().slice(0, 19);
}

/** The rows of a card body: each label, without its colon, with its value. */
function labelled($: CheerioAPI, body: Cheerio<AnyNode>): { label: string; value: Cheerio<AnyNode> }[] {
  return body.children('.row').toArray().map((row) => ({
    label: clean($(row).children('.text-muted').first().text(), 80).replace(/:$/, ''),
    value: $(row).children('.col-8').first(),
  }));
}

function events($: CheerioAPI, view: Cheerio<AnyNode>): CarrierEvent[] {
  const rows = labelled($, view.children('.card-body').first());
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'TCE Courier returned an invalid history');
  const read: { clock: string; status?: string; code?: string; text?: string }[] = [];
  for (const { label, value } of rows) {
    if (label === 'Dată & oră') read.push({ clock: tceWallClock(value.text()) });
    else if (!read.length) throw new SchemaError(PROVIDER, 'TCE Courier returned an event without its time');
    else if (label === 'Status expediere') {
      const code = /^\((\d{1,6})\)$/.exec(clean(value.children('code').text(), 20))?.[1];
      read.at(-1)!.status = clean(value.clone().children('code').remove().end().text(), 200);
      if (code) read.at(-1)!.code = code;
    } else if (label === 'Descriere') read.at(-1)!.text = clean(value.text(), 500);
  }
  const listed = read.map(({ clock, status, code, text }): CarrierEvent => {
    const description = text || status;
    if (!description) throw new SchemaError(PROVIDER, 'TCE Courier returned an event without a status');
    const staged = tceStage(code ?? null, status ?? '', text ?? '');
    return { local_time: clock, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  // The page lists the events oldest first; they are reversed before the sort, so events of one clock keep its order.
  return listed.reverse().sort((left, right) => right.local_time!.localeCompare(left.local_time!));
}

/** One reply of the tracker for an ID: its shipment, or no shipment under it. */
export function parseTcePage(html: string, raw: string): CarrierResult {
  const number = normalizeTceNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'TCE Courier answered with a browser check');
  // A page cut short could have lost its events.
  if (!/<\/main>/i.test(html)) throw new SchemaError(PROVIDER, 'TCE Courier returned an incomplete page');
  const $ = load(html);
  if (clean($('title').first().text(), 80) !== 'TCE App' || $(`form[action="${TCE_TRACKER}"] input[name="id"]`).length !== 1) {
    throw new SchemaError(PROVIDER, 'TCE Courier answered with a page other than its tracker');
  }
  const main = $('main').first();
  const shipment = main.find('.card').filter((_, card) => clean($(card).children('.card-header').text(), 80) === 'Expediere');
  if (!shipment.length) {
    const alerts = main.find('.alert');
    if (alerts.length === 1 && alerts.hasClass('alert-danger') && NOT_FOUND.test(clean(alerts.text(), 200))) {
      throw new NotFoundError(PROVIDER, 'TCE Courier has no shipment under this ID');
    }
    if (alerts.length) throw new IndeterminateError(PROVIDER, 'TCE Courier answered with a notice');
    throw new SchemaError(PROVIDER, 'TCE Courier answered without a shipment or a notice');
  }
  if (shipment.length !== 1) throw new SchemaError(PROVIDER, 'TCE Courier returned an invalid shipment');
  const fields = new Map(labelled($, shipment.children('.card-body').first()).map(({ label, value }) => [label, value]));
  if (clean(fields.get('ID')?.text() ?? '', 40) !== number) throw new IndeterminateError(PROVIDER, 'TCE Courier answered for another shipment');

  const view = main.find('#chronological-view');
  if (view.length !== 1) throw new SchemaError(PROVIDER, 'TCE Courier returned a shipment without its events');
  const history = events($, view);
  // The destination goes from the country over the county to the town.
  const places = (fields.get('Destinație')?.find('.breadcrumb-item').toArray() ?? []).map((item) => clean($(item).text(), 80));
  const destination = countryCode(places[0] ?? '');
  const town = places.length === 3 ? places[2]! : '';
  if (!history.length) throw new NoHistoryError(PROVIDER, 'TCE Courier lists the shipment without events', { reason: 'listed' });

  const latest = history[0]!;
  const lead = leadingScan(history, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(/\p{L}/u.test(town) ? { receiver_address: town } : {}),
    events: history,
  };
}
