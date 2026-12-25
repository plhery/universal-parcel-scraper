/**
 * G.L.E.'s tracker. Its aGiLE platform's guide page, `agile.glecolombia.com/GLEWeb/Home/DetailsGuia?guia={number}`,
 * renders the guide on the server: the number after "aGiLE" (and a partner's guide after the partner's name), the
 * guide's details (`tituloDetalle`: creation, the customer's document, weight, units, origin, destination,
 * service, last state, committed date) and the scans (`rastreoEstadosInfo`, `rastreoEstadosInfoNovedad` for
 * novelties) as code, state, detail and a 12-hour wall clock. A guide it does not hold reads "No existe o no se
 * encuentra la guía".
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { gleStage, statusMap } from './status.js';

export const PROVIDER = 'G.L.E.';
export const GLE_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// G.L.E. publishes no layout; its guides are runs of digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,24}$/;
// "2022/09/30 08:50:00 PM", the page's 12-hour clock.
const CLOCK = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP])\.? ?M\.?$/i;
const DAY = /^(\d{4})\/(\d{2})\/(\d{2})$/;
const MISSING = /no existe o no se encuentra la gu[ií]a/i;

/** A G.L.E. guide number, upper case and without spaces, as the page reads it. */
export function normalizeGleNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guides are 6 to 24 letters and digits`);
  return number;
}

const validDay = (year: number, month: number, day: number) => {
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
};

/** A scan's 12-hour clock as a wall clock, checked as a real date and time. */
function readClock(value: string): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  if (!validDay(year, month, day) || hour < 1 || hour > 12 || minute > 59 || Number(match[6] ?? 0) > 59) return null;
  const hours = (hour % 12) + (match[7]!.toUpperCase() === 'P' ? 12 : 0);
  return `${match[1]}-${match[2]}-${match[3]}T${String(hours).padStart(2, '0')}:${match[5]}:${match[6] ?? '00'}`;
}

function readDay(value: string): string | null {
  const match = DAY.exec(value);
  return match && validDay(Number(match[1]), Number(match[2]), Number(match[3])) ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** The guide's details by their label, without the trailing colon. */
function details($: CheerioAPI): Map<string, string> {
  const fields = new Map<string, string>();
  $('.tituloDetalle').each((_, element) => {
    const span = $(element).children('span').first().text();
    const label = clean(span, 80).replace(/:$/, '').toLowerCase();
    const value = clean($(element).text().replace(span, ' '), 200);
    if (label) fields.set(label, value);
  });
  return fields;
}

/** The detail of a scan without the customer's document reference, which some details start with. */
function withoutReference(detail: string, reference: string): string {
  if (!reference || !detail.includes(reference)) return detail;
  return detail.split(reference).join(' ').replace(/^[\s_:-]+|[\s_:-]+$/g, '').replace(/\s+/g, ' ');
}

/** The guide page for one number: its scans newest first, staged by code and wording, and its details. */
export function parseGleGuide(html: string, raw: string): CarrierResult {
  const number = normalizeGleNumber(raw);
  const $ = load(html);
  const content = $('.body-content');
  if (!content.length) {
    if (/\/Account\/Login/i.test($('form').attr('action') ?? '') || $('input[type="password"]').length) {
      throw new TransportError(PROVIDER, `${PROVIDER} asked for a login`);
    }
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without a guide`);
  }
  const header = content.find('.h2-rojo').first();
  if (!header.length) {
    if (MISSING.test(clean(content.text(), 4000))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without a guide`);
  }
  // "aGiLE <b>number</b> <br> PARTNER <b>number</b>": the first bold number is G.L.E.'s guide.
  const own = clean(header.find('b').first().text(), 40).toUpperCase();
  if (!/^aGiLE\b/i.test(clean(header.text(), 200))) throw new SchemaError(PROVIDER, `${PROVIDER} changed its guide header`);
  if (own !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guide`);

  // The partner that delivers names no catalog carrier; its guide stands alone.
  const partner = clean(header.find('b').eq(1).text(), 40).toUpperCase();
  const fields = details($);
  const reference = fields.get('documento') ?? '';
  const created = readClock(fields.get('fecha creación guía') ?? '');
  const rows = content.find('.rastreoEstadosInfo, .rastreoEstadosInfoNovedad');
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  rows.each((_, element) => {
    const cells = $(element).children('div').map((__, cell) => clean($(cell).text(), 300)).get();
    if (cells.length !== 4) throw new SchemaError(PROVIDER, `${PROVIDER} changed its scan rows`);
    const [code, state, rawDetail, clock] = cells as [string, string, string, string];
    if (!state) return;
    const when = readClock(clock);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    // A scan dated before the guide's creation day is a stray row of an earlier guide.
    if (created && when.slice(0, 10) < created.slice(0, 10)) return;
    const detail = withoutReference(rawDetail, reference);
    const description = detail && detail !== state ? `${state} - ${detail}` : state;
    const key = JSON.stringify([when, code, description]);
    if (seen.has(key)) return;
    seen.add(key);
    const staged = gleStage(code, state, detail);
    events.push({ local_time: when, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  });
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page mostly lists them; the page's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const weight = /^(\d+(?:[.,]\d+)?) ?kg$/i.exec(fields.get('peso') ?? '');
  const kilos = weight ? Number(weight[1]!.replace(',', '.')) : NaN;
  const service = fields.get('servicio') ?? '';
  const town = fields.get('destino') ?? '';
  // The committed day stands until the parcel is delivered, returned or waiting, or scanned past it.
  const due = readDay(fields.get('fecha compromiso') ?? '');
  const awaited = due && due >= latest.local_time!.slice(0, 10) && !['delivered', 'returned', 'ready_for_pickup'].includes(stage ?? '');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: awaited ? due : null,
    ...(partner !== number && NUMBER.test(partner) ? { delivery_tracking_number: partner } : {}),
    ...(/\p{L}/u.test(town) ? { receiver_address: town } : {}),
    ...(Number.isFinite(kilos) && kilos > 0 ? { weight_kg: kilos } : {}),
    ...(service ? { service_name: service } : {}),
    events,
  };
}
