import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isMandaeOwnScan, MANDAE_ORDER_LABELS, mandaeOrderStage, mandaeStage } from './status.js';

export const PROVIDER = 'Mandaê';

const MAX_SCANS = 500;
// Mandaê's own code (a store's letters and its item number, or a bare number) or the code of the
// partner carrier that took the parcel; Rastreaê's search field takes either.
const CODE = /^[A-Z0-9]{6,40}$/;
// A code with its day and a counter after the store's letters, "BTON-2612080000002915": Rastreaê knows it only with its hyphen.
const DATED = /^([A-Z]{4,5})(2\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{10})$/;
const STATE = /^[A-Za-z]{1,40}$/;
const ARRIVAL = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})$/;
// A partner's clock that lost its hour: a whole minute of the day's first hour, no higher than 23, as if the hour stood
// in the minutes. Its day holds.
const LOST_HOUR = /^(\d{4}-\d{2}-\d{2})T00:(?:[01]\d|2[0-3]):00(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})$/;
// Places such a scan after its day's timed ones, among which Mandaê's hand-over to the partner is.
const LATE_IN_DAY_MS = 23 * 3_600_000;
// The scan that hands the parcel over names the partner carrier and its code for it.
const POSTED = /\bpostada via (?:.{1,60}? )?com o código ([A-Z0-9-]{4,40})\.?\s*$/i;
// Mandaê's stock sentences, which say again what the scan's title says or name the partner's code.
const STOCK = [
  /Muito bem! Sua entrega foi realizada e esperamos que goste do seu produto\./i,
  /Sua encomenda já está a caminho do seu endereço e em breve será entregue\. Fique atento e aproveite sua compra! =\)/i,
  /Sua encomenda está sendo transferida de unidade de distribuição\.?/i,
  /Sua encomenda foi encaminhada para uma unidade da transportadora\.?/i,
  /Sua encomenda foi processada na unidade da transportadora\. Acompanhe as próximas atualizações\./i,
  /^.*\bpostada via (?:.{1,60}? )?com o código [A-Z0-9-]{4,40}\.?/i,
];
// States whose stage no scan carries: the parcel's end or a problem with it.
const STATE_DECIDES = new Set<Stage>(['delivered', 'returned', 'exception', 'ready_for_pickup']);

export function normalizeMandaeNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (CODE.test(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Mandaê tracks codes of six to forty letters and digits');
}

/** The code as Rastreaê writes it, which its page and its API ask for. */
export function rastreaeCode(raw: string): string {
  return normalizeMandaeNumber(raw).replace(DATED, '$1-$2');
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Mandaê returned an invalid ${key}`);
  return clean(value, maxLength);
}

interface Scan { event: CarrierEvent; timestamp: number; partnerCode?: string }

/** What the sentence beside a title adds to it: the partner carrier's own words, without Mandaê's stock ones. */
function partnerNote(sentence: string): string {
  return clean(STOCK.reduce((note, stock) => note.replace(stock, ' '), sentence), 300);
}

/** Whether every scan a partner made comes with a clock that lost its hour; Mandaê stamps its own to the second. */
function lostHours(rows: readonly unknown[]): boolean {
  const partners = rows.filter(row => isRecord(row) && typeof row.descricao === 'string' && !isMandaeOwnScan(row.descricao));
  return partners.every(row => isRecord(row) && typeof row.dataHora === 'string' && LOST_HOUR.test(row.dataHora));
}

function scanOf(row: unknown, hourless: boolean): Scan {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Mandaê returned an invalid scan');
  const title = text(row, 'descricao', 200);
  if (!title) throw new SchemaError(PROVIDER, 'Mandaê returned a scan without a title');
  const stamp = text(row, 'dataHora', 40), time = explicitOffsetTime(stamp);
  const day = hourless ? LOST_HOUR.exec(stamp)?.[1] : undefined;
  if (!time) throw new SchemaError(PROVIDER, 'Mandaê returned an invalid scan time');
  const sentence = text(row, 'complemento', 500);
  const partnerCode = POSTED.exec(sentence)?.[1]?.toUpperCase().replaceAll('-', '');
  const staged = mandaeStage(title);
  const note = partnerNote(sentence);
  const noted = note ? `${title} (${note})` : title;
  // Some scans carry milliseconds; the second is what other sources give for the same scan.
  return {
    event: {
      ...(day ? { local_time: day } : { time: time.iso.replace(/\.\d+(?=[+-]|Z$)/, '') }),
      // A title no rule reads stays alone, so that it is still read as the title it is.
      description: staged ? noted : title,
      ...(note && !staged ? { original_description: noted } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    },
    timestamp: Math.floor(time.timestamp / 1000) * 1000 + (day ? LATE_IN_DAY_MS : 0),
    ...(partnerCode ? { partnerCode } : {}),
  };
}

/**
 * The reply of `GET rastreae.api.mandae.com.br/v2/rastreamentos/{code}`, which Rastreaê's result
 * page makes once AWS WAF's check passes: the order's state, its milestones and `historico`, the
 * scans with their offsets. Asked by the partner carrier's code, it answers with Mandaê's record,
 * whose own code becomes the canonical number. What the sentence beside a scan title adds to it
 * follows the title in brackets; the milestones and the partner's name are not read.
 */
export function parseMandae(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeMandaeNumber(rawNumber);
  if (!isRecord(payload) || !Array.isArray(payload.historico)) throw new SchemaError(PROVIDER, 'Mandaê returned an invalid reply');
  const own = normalizeTrackingNumber(text(payload, 'codigoRastreamento', 60));
  if (!CODE.test(own)) throw new SchemaError(PROVIDER, 'Mandaê returned an invalid code');
  const state = text(payload, 'situacaoEncomenda', 60);
  if (state && !STATE.test(state)) throw new SchemaError(PROVIDER, 'Mandaê returned an invalid order state');
  if (payload.historico.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Mandaê returned an oversized history');

  const hourless = lostHours(payload.historico);
  const scans = payload.historico.map(row => scanOf(row, hourless));
  if (own !== number && !scans.some(scan => scan.partnerCode === number)) {
    throw new IndeterminateError(PROVIDER, 'Mandaê answered with a record that names neither the code nor its partner\'s');
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'Mandaê lists the order but holds no scan yet', { reason: 'listed' });

  const seen = new Set<string>();
  const ordered = scans.filter(({ event }) => {
    // A scan the reply lists twice is kept once.
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
  // Newest first, as the page lists them; scans at the same instant keep the reply's order.
  ordered.sort((left, right) => right.timestamp - left.timestamp);
  const events = ordered.map(({ event }) => event);

  const latest = events[0]!;
  const scanned = events.find(event => event.stage);
  const stated = state ? mandaeOrderStage(state) : undefined;
  const byState = stated !== undefined && (STATE_DECIDES.has(stated) || !scanned) && scanned?.stage !== stated;
  const stage = (byState ? stated : scanned?.stage) as Stage | undefined;
  const arrival = ARRIVAL.exec(text(payload, 'dataChegadaVendida', 40))?.[1];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: byState ? 'carrier_map' : scanned!.stage_source! } : {}),
    last_status_text: byState ? MANDAE_ORDER_LABELS[state] ?? state : latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    // The arrival day the store promised at the sale.
    expected_delivery: arrival && stage !== 'delivered' ? arrival : null,
    ...(own !== number ? { canonical_tracking_number: own } : {}),
    events,
  };
}
