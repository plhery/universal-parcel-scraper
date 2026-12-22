import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import { isTag, type AnyNode, type Element } from 'domhandler';
import { DateTime } from 'luxon';
import { isValidCpf } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { braspressStage } from './status.js';

export const PROVIDER = 'braspress';
// The tracker's pages are under ten kilobytes; a CPF's list of shipments stays far below this.
export const BRASPRESS_MAX_BYTES = 1024 * 1024;

const MAX_SHIPMENTS = 100;
const MAX_ROWS = 500;
// The tracker's notices: nothing found for the tax id, and a tax id its own check refuses.
const NONE_FOUND = /^nenhuma encomenda foi encontrada!?$/i;
const REFUSED = /^cpf ou cnpj inv[aá]lido!?$/i;
// A day, with the clock when the tracker gives one: "16/12/2026 14:05".
const CLOCK = /^(\d{2})\/(\d{2})\/(\d{4})(?:\D{1,8}?(\d{2}):(\d{2})(?::(\d{2}))?)?$/;
// A run of six or more digits, as phone and tax id numbers are written.
const DIGITS = /\d(?:[\s./-]?\d){5,}/g;
// A bot check or firewall page, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|captcha|incapsula|support ID/i;

/**
 * Braspress's tracker finds a recipient's shipments by the CPF alone, as its
 * form takes it. The CPF needs valid check digits, as the form's own check
 * holds; it is sent as its eleven digits.
 */
export function normalizeBraspressCpf(raw: string): string {
  const written = typeof raw === 'string' && raw.length <= 64 ? raw.trim().replace(/\s+/g, '') : '';
  if (isValidCpf(written)) return written.replace(/\D/g, '');
  throw new InvalidInputError(PROVIDER, 'Braspress tracks by the recipient\'s CPF');
}

const blocked = (html: string) => BLOCKED.test(html.slice(0, 64_000));

function unexpected(html: string, message: string): never {
  if (blocked(html)) throw new ChallengeError(PROVIDER, 'Braspress answered with a browser check');
  throw new SchemaError(PROVIDER, message);
}

const text = (node: Cheerio<AnyNode>, maxLength = 200) => clean(node.text(), maxLength);

/** A calendar-checked day, with its wall clock when shown; parsing in UTC assigns no offset. */
function wallClock(shown: string): string {
  const parts = CLOCK.exec(shown);
  if (!parts) throw new SchemaError(PROVIDER, 'Braspress returned an invalid date');
  const [, day, month, year, hour, minute, second] = parts;
  const date = `${year}-${month}-${day}`;
  const local = hour ? `${date}T${hour}:${minute}${second ? `:${second}` : ''}` : date;
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  const format = hour ? second ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm" : 'yyyy-MM-dd';
  // Luxon rolls 24:00 over to the next day; only a date that reads back unchanged is kept.
  if (!parsed.isValid || parsed.toFormat(format) !== local || parsed.year < 2000) {
    throw new SchemaError(PROVIDER, 'Braspress returned an invalid date');
  }
  return local;
}

interface Shipment {
  status: string;
  expected: string;
  service: string;
  events: Row[];
}

interface Row { clock: string; event: CarrierEvent; index: number }

/** The value of a shipment row's cell, by its class or else by the summary table's heading. */
function cell($: CheerioAPI, row: Cheerio<Element>, className: string, heading: RegExp): string {
  const classed = row.find(`.${className}`).first();
  if (classed.length) return text(classed, 120);
  const headings = row.closest('table').find('thead th, tr:first-child th').map((_, element) => clean($(element).text(), 60)).get();
  const at = headings.findIndex((label) => heading.test(label));
  return at < 0 ? '' : text(row.children('td').eq(at), 120);
}

/**
 * The shipments the tracker lists: each a row of its summary table, with the
 * status, the expected delivery day and the kind of delivery.
 */
function shipmentRows($: CheerioAPI): Cheerio<Element>[] {
  const classed = $('.dt-status').closest('tr');
  const rows = classed.length ? classed : $('table.table-striped').filter((_, table) =>
    $(table).find('th').toArray().some((heading) => /^status$/i.test(clean($(heading).text(), 40))))
    .find('tbody tr').filter((_, row) => $(row).children('td').length > 0);
  return rows.toArray().filter(isTag).map((row) => $(row));
}

/**
 * A shipment's history: pairs of a date and an entry, oldest first. An entry's
 * runs of digits, which could be a phone or tax id number, are not read.
 */
function history($: CheerioAPI, container: Cheerio<Element>): Row[] {
  const dates = container.find('.vertical-time-line-date');
  const entries = container.find('.vertical-time-line-info');
  if (dates.length !== entries.length) throw new SchemaError(PROVIDER, 'Braspress returned an uneven history');
  if (dates.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Braspress returned an oversized history');
  return dates.map((index, element) => {
    const wording = clean(text(entries.eq(index), 300).replace(DIGITS, ' '), 300);
    if (!wording) throw new SchemaError(PROVIDER, 'Braspress returned a history entry without wording');
    const clock = wallClock(text($(element), 60));
    const staged = braspressStage(wording);
    const event: CarrierEvent = {
      local_time: clock,
      description: wording,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    return { clock, event, index };
  }).get();
}

/** The newest clock of a history, or the empty string. */
const newest = (shipment: Shipment) => shipment.events.reduce((latest, { clock }) => clock > latest ? clock : latest, '');

/**
 * The tracker's reply to a CPF (`/w/tracking/find`). A CPF can have several
 * shipments: the one with the newest history entry is read, and the first
 * listed when none has one. A notice in place of the list says that nothing
 * was found, or that Braspress's own check refused the tax id.
 */
export function parseBraspress(html: string): CarrierResult {
  const $ = load(html);
  const notice = $('.alert-danger, .alert-warning').map((_, element) => clean($(element).text(), 200)).get().filter(Boolean);
  if (notice.some((line) => NONE_FOUND.test(line))) throw new NotFoundError(PROVIDER);
  if (notice.some((line) => REFUSED.test(line))) throw new InvalidInputError(PROVIDER, 'Braspress refused the CPF');

  const rows = shipmentRows($);
  if (!rows.length) {
    unexpected(html, notice.length ? 'Braspress answered with an unknown notice' : 'Braspress returned an unexpected page');
  }
  if (rows.length > MAX_SHIPMENTS) throw new SchemaError(PROVIDER, 'Braspress returned an oversized list');
  const containers = $('.details-container').toArray().map((element) => $(element));
  // One shipment owns every history on the page; several pair with theirs in the page's order.
  if (rows.length > 1 && containers.length !== rows.length) {
    throw new SchemaError(PROVIDER, 'Braspress returned shipments and histories that do not pair');
  }
  const shipments: Shipment[] = rows.map((row, at) => ({
    status: clean(cell($, row, 'dt-status', /^status$/i).replace(DIGITS, ' '), 120),
    expected: cell($, row, 'dt-previsao-entrega', /^previs[aã]o de entrega$/i),
    service: cell($, row, 'dt-tipo-entrega', /^tipo de entrega$/i),
    events: (rows.length === 1 ? containers : [containers[at]!]).flatMap((container) => history($, container)),
  }));
  const chosen = shipments.reduce((best, shipment) => newest(shipment) > newest(best) ? shipment : best, shipments[0]!);

  // Oldest first by clock; entries at the same clock keep the reply's order.
  const ordered = [...chosen.events].sort((left, right) => left.clock.localeCompare(right.clock) || left.index - right.index);
  const seen = new Set<string>();
  const newestFirst = ordered.filter(({ event }) => {
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).map(({ event }) => event).reverse();
  const latest = newestFirst[0];
  const summary = chosen.status ? braspressStage(chosen.status) : null;
  const current = newestFirst.find((event) => event.stage);
  const stage = (current?.stage ?? summary?.stage) as Stage | undefined;
  const source = current?.stage_source ?? summary?.source;
  const statusText = latest?.description ?? chosen.status;
  if (!statusText) throw new SchemaError(PROVIDER, 'Braspress returned a shipment without a status');
  const expected = chosen.expected && CLOCK.test(chosen.expected) && stage !== 'delivered' ? wallClock(chosen.expected).slice(0, 10) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: statusText,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time } : {}),
    expected_delivery: expected,
    ...(chosen.service ? { service_name: chosen.service } : {}),
    events: newestFirst,
  };
}
