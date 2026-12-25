import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { signerOrSpot } from '../../core/result/signer.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { azulCargoTerminal, azulCargoTitle } from './place.js';
import { azulCargoStage } from './status.js';

export const PROVIDER = 'Azul Cargo Express';
export const AZUL_CARGO_MAX_BYTES = 3_000_000;
export const AZUL_CARGO_ZONE = 'America/Sao_Paulo';
const MAX_ROWS = 200;
const NO_SCAN: ReadonlySet<Stage> = new Set(['out_for_delivery', 'ready_for_pickup']);
// On the day of a round, these scans follow it.
const AFTER_ROUND: ReadonlySet<string | undefined> = new Set(['failed_attempt', 'delivered', 'returned']);
// A leap day needs up to four years back.
const YEARS_BACK = 4;
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
// "14 de novembro - 17:13": a day, a month and a clock, without a year.
const CLOCK = /^(\d{1,2}) de ([a-zç]+) - (\d{1,2}):(\d{2})$/i;
// The progress rail dates a phase by its day, "14/11/2026"; one written like the scans' clocks, without a year, reads too.
const RAIL_DAY = /^(\d{1,2})(?:\/| de )(\d{1,2}|[a-zç]+)(?:(?:\/| de )(\d{4}))?$/i;
// "Recebido por: Recebido em nome de: Exemplo": taken in the recipient's name, by somebody the page doesn't tell.
const IN_THE_NAME_OF = /^Recebido em nome de:\s*(\S.*)$/i;
// Every scan counts the volumes it moved, "Volume(s): 1/1".
const VOLUMES = /^Volume\(s\):\s*\d+\s*\/\s*\d+$/i;
const BLOCKED = /<title>\s*(?:Access Denied|Request Rejected|403 Forbidden)\s*<\/title>|errors\.edgesuite\.net/i;

/**
 * An AWB of eight digits, or eleven. The tracker's own form splits a pasted
 * 577 prefix (Azul's IATA airline code) off the eight-digit serial.
 */
export function normalizeAzulCargoNumber(raw: string): string {
  const number = raw.length <= 40 ? raw.replace(/[\s.-]/g, '') : '';
  if (/^577\d{8}$/.test(number)) return number.slice(3);
  if (!/^(?:\d{8}|\d{11})$/.test(number)) throw new InvalidInputError(PROVIDER, 'Azul Cargo Express requires an AWB of eight or eleven digits');
  return number;
}

/** The tracker's own share link, which answers like its form. */
export function azulCargoTrackingUrl(raw: string): string {
  return `https://www.azullogistica.com.br/Rastreio/Rastrear?${new URLSearchParams({ awb: normalizeAzulCargoNumber(raw) })}`;
}

/** A date without a year, in the latest that puts it no later than the day after the read in Brasília. */
function latestDate(date: { month: number; day: number; hour?: number; minute?: number }, now: number): DateTime | null {
  const latest = DateTime.fromMillis(now, { zone: AZUL_CARGO_ZONE }).plus({ days: 1 });
  for (let year = latest.year; year >= latest.year - YEARS_BACK; year -= 1) {
    const wall = firstOccurrence(DateTime.fromObject({ year, ...date }, { zone: AZUL_CARGO_ZONE }));
    if (wall.isValid && wall.toMillis() <= latest.toMillis()) return wall;
  }
  return null;
}

function wallClock(text: string, now: number): string {
  const match = CLOCK.exec(text);
  const month = match ? MONTHS.indexOf(match[2]!.toLowerCase()) + 1 : 0;
  if (!match || !month) throw new SchemaError(PROVIDER, 'Azul Cargo Express returned a scan clock it cannot read');
  const [day, hour, minute] = [match[1], match[3], match[4]].map(Number) as [number, number, number];
  if (hour > 23) throw new SchemaError(PROVIDER, 'Azul Cargo Express returned an invalid scan clock');
  const wall = latestDate({ month, day, hour, minute }, now);
  if (!wall) throw new SchemaError(PROVIDER, 'Azul Cargo Express returned an invalid scan clock');
  return wall.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

function railDay(text: string, now: number): string | null {
  const match = RAIL_DAY.exec(text);
  const month = match ? MONTHS.indexOf(match[2]!.toLowerCase()) + 1 || Number(match[2]) : 0;
  if (!match || !month) return null;
  const day = Number(match[1]);
  const date = match[3] ? DateTime.fromObject({ year: Number(match[3]), month, day }, { zone: 'UTC' }) : latestDate({ month, day }, now);
  return date?.isValid ? date.toFormat('yyyy-MM-dd') : null;
}

function field(card: Cheerio<AnyNode>, $: CheerioAPI, label: string): string {
  const row = card.find('.rodape .grupo').filter((_index, element) => clean($(element).children('.labelDados').text()) === label);
  return row.length ? clean(row.first().children('.dados').text(), 120) : '';
}

/**
 * The delivery round and the wait for collection, which no scan gives: the rail dates each phase up to the
 * parcel's own by its day alone. A phase left undated gives no row.
 */
function railSteps(card: Cheerio<AnyNode>, $: CheerioAPI, phase: string, now: number): CarrierEvent[] {
  const steps: CarrierEvent[] = [];
  card.find('.dadosStatus').first().children('.cardStatus').each((_index, element) => {
    const description = clean($(element).children('.descricaoStatus').text(), 120);
    const day = railDay(clean($(element).children('.dataStatus').text(), 40), now);
    const step = description && day ? azulCargoStage(description) : null;
    if (step && NO_SCAN.has(step.stage)) steps.push({ local_time: day!, description, stage: step.stage, stage_source: step.source });
    return description !== phase;
  });
  return steps;
}

/** The share link's server-rendered page: one card per requested AWB, its full history kept hidden. */
export function parseAzulCargo(html: string, raw: string, now = Date.now()): CarrierResult {
  const number = normalizeAzulCargoNumber(raw);
  if (html.length > AZUL_CARGO_MAX_BYTES) throw new SchemaError(PROVIDER, 'Azul Cargo Express returned an oversized page');
  if (BLOCKED.test(html)) throw new ChallengeError(PROVIDER, 'Azul Cargo Express refused the tracking page');
  const $ = load(html);
  const cards = $('.cardRastreio');
  // "Nenhum rastreio encontrado para o(s) seguinte(s) Código(s): " and the codes in bold.
  const notice = $('.mensagem').filter((_index, element) => clean($(element).children('span').text()).startsWith('Nenhum rastreio encontrado'));
  const missing = clean(notice.first().children('strong').text(), 400).split(',').map(code => code.trim());
  if (!cards.length) {
    if (missing.includes(number)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Azul Cargo Express returned no tracking result');
  }
  const card = cards.filter((_index, element) => $(element).attr('id') === number);
  if (cards.length !== 1 || card.length !== 1) throw new IndeterminateError(PROVIDER, 'Azul Cargo Express answered for another AWB');
  const rows = card.find('.detalhado .detalhadoNormal .cardDetalhado').not('.titulo');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Azul Cargo Express returned too many scans');
  const events: CarrierEvent[] = [];
  let signedBy = '';
  rows.each((_index, element) => {
    const row = $(element);
    const clock = wallClock(clean(row.children('.dataStatus').find('p').first().text(), 60), now);
    const title = clean(row.find('.tituloDescricao').first().text(), 300);
    // A scan's terminal follows its wording after a comma, or stands on its own line.
    const { wording, location: terminal } = azulCargoTitle(title);
    let location = terminal;
    let receiver = '';
    const notes: string[] = [];
    row.find('.descricaoStatus > p').not('.tituloDescricao, .d-block').each((_line, line) => {
      const text = clean($(line).text(), 200);
      const place = azulCargoTerminal(text);
      const taker = /^Recebido por:\s*(.{1,120})$/.exec(text)?.[1]?.trim();
      location ||= place;
      receiver = taker ?? receiver;
      if (text && !place && taker === undefined && !VOLUMES.test(text)) notes.push(text);
    });
    if (!wording) throw new SchemaError(PROVIDER, 'Azul Cargo Express returned a scan without wording');
    const classified = azulCargoStage(wording);
    if (receiver && classified?.stage === 'delivered' && !signedBy) signedBy = receiver;
    // A delivery attempt gives its reason on the line below it, "Local de entrega fechado": it stays with the attempt.
    const reason = classified?.stage === 'failed_attempt' ? notes.slice(0, 2).join('; ') : '';
    events.push({ local_time: clock, description: reason ? `${wording}: ${reason}` : wording, ...(location ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) });
  });
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // The page lists the newest first; equal clocks keep that order.
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const phase = field(card, $, 'Último Status');
  for (const step of railSteps(card, $, phase, now)) {
    if (events.some(event => event.stage === step.stage)) continue;
    const older = events.findIndex(({ local_time: clock, stage }) => clock!.slice(0, 10) < step.local_time!
      || clock!.startsWith(step.local_time!) && !AFTER_ROUND.has(stage));
    events.splice(older < 0 ? events.length : older, 0, step);
  }
  const newest = events[0]!;
  // The rail has no phase for a missed delivery: its "Saiu para Entrega" keeps the first round's day and
  // covers every attempt after it, so the newest attempt is the parcel's latest state.
  const attempted = newest.stage === 'failed_attempt' && (phase ? azulCargoStage(phase) : null)?.stage === 'out_for_delivery';
  const wording = attempted ? '' : phase;
  const current: ClassifiedWording | null = (wording ? azulCargoStage(wording) : null)
    ?? (newest.stage ? { stage: newest.stage as Stage, source: newest.stage_source as ClassifiedWording['source'] } : null);
  const finished = current?.stage === 'delivered' || current?.stage === 'returned';
  const forecast = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(clean(card.find('.header .previsaoEntrega span').first().text(), 20));
  const due = forecast && DateTime.fromObject({ year: Number(forecast[3]), month: Number(forecast[2]), day: Number(forecast[1]) }, { zone: 'UTC' });
  const service = clean(card.find('.header .tipoEntrega span').first().text(), 60);
  const weight = /^\d{1,6}(?:,\d{1,3})?$/.test(field(card, $, 'Peso (Kg)')) ? Number(field(card, $, 'Peso (Kg)').replace(',', '.')) : null;
  const recipient = IN_THE_NAME_OF.exec(signedBy)?.[1]?.trim();
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: wording || events[0]!.description!, last_update: null, last_update_local: events[0]!.local_time!,
    expected_delivery: !finished && due?.isValid ? due.toISODate() : null,
    ...(service ? { service_name: service } : {}),
    ...(weight !== null && weight > 0 ? { weight_kg: weight } : {}),
    ...(recipient ? { receiver_name: recipient } : signerOrSpot(signedBy)),
    events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}),
  };
}
