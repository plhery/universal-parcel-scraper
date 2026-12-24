/**
 * Pallex Italia's tracker. The tracking page at tracking.pallexitalia.it asks
 * `GET /api/tracking/<number>?format=json` for one consignment. A consignment it holds answers HTTP 200
 * with the consignment (`spedizione`: its dates, pieces, weight, volume, references and any cash on
 * delivery), the delivering depot (`deposito`, with its phones) and the outcomes newest first (`esiti`:
 * `dataEsito`, `descrizioneEsito`, `descrizioneDepositoEsito`, the outcome type `idTipologiaEsito`, whether
 * it closes the consignment `esitoChiusura`, and free notes `noteEsito`). A number it does not hold answers
 * HTTP 500 with `success` false and the message "Siamo spiacenti, ma la spedizione <number> non è stata
 * trovata…"; its other failures answer HTTP 500 too.
 *
 * The page shows an outcome's `dataEsito` ("2026-03-14 10:32:05") as it comes, so it is kept as a wall
 * clock. References, cash on delivery, the depot's phones and the notes, which can name people, are not read.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { pallexCodeStage, pallexWordingStage, statusMap } from './status.js';

export const PROVIDER = 'Pallex Italia';
// A consignment's reply is a few kilobytes.
export const PALLEX_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The tracking page's own check takes IT and ten digits, or a depot's code and its reference
// (`c<digits>_r<reference>`), which the reply cannot be bound to and is not sent.
const NUMBER = /^IT\d{10}$/;
// "2026-03-14 10:32:05", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// A day, with or without a time after it.
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/;
// "Siamo spiacenti, ma la spedizione IT0000000001 non è stata trovata."
const NOT_FOUND = /\bla spedizione\s+(\S*)\s*non [eè] stata trovata\b/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|captcha-delivery|awswaf/i;
// Stages after which the delivery estimate no longer applies.
const SETTLED: ReadonlySet<Stage> = new Set(['delivered', 'returned']);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Pallex Italia consignment number, upper case and without spaces. */
export function normalizePallexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} consignment numbers are IT and ten digits`);
  return number;
}

/**
 * The answer to a lookup the tracker failed with HTTP 500: its not-found message for the number asked
 * is a number it does not hold; the message for another number is inconclusive, and any other failure an
 * unavailable tracker.
 */
export function pallexRefusal(status: number, body: string, number: string): Error {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    reply = null;
  }
  const missing = isRecord(reply) && reply.success === false ? NOT_FOUND.exec(text(reply.message, 400)) : null;
  if (status === 500 && missing) {
    if (squeeze(missing[1]!) === number) return new NotFoundError(PROVIDER);
    return new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  return new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

/** An outcome's wall clock, checked as a real date and time. */
function wallClock(value: unknown): string | null {
  const match = CLOCK.exec(text(value, 40));
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  return match && date ? `${date}T${match[4]}:${match[5]}:${match[6] ?? '00'}` : null;
}

/** A day the consignment gives, or null when it gives none it can be read as. */
function day(value: unknown): string | null {
  const match = DAY.exec(text(value, 40));
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** An outcome type, as a string, or null when the outcome has none. */
function outcomeType(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid outcome type`);
  return String(value);
}

/** The day the page gives as the delivery's: the one booked with the recipient, else the forecast. */
function estimate(shipment: Record<string, unknown>): string | null {
  if (day(shipment.dataConsegnaEffettiva)) return null;
  return shipment.prenotazioneConsegna === true ? day(shipment.dataConsegnaPrenotata) : day(shipment.dataConsegnaPrevista);
}

/** The consignment the tracker holds under one number: its outcomes newest first, staged by their types. */
export function parsePallexReply(body: string, raw: string): CarrierResult {
  const number = normalizePallexNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  // The page reads an empty reply as a number it cannot look up.
  if (reply === null) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a consignment`);
  if (!isRecord(reply) || !isRecord(reply.spedizione)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid consignment`);
  const shipment = reply.spedizione;
  const echoed = [reply.codiceSpedizione, shipment.codiceSpedizione].map((value) => text(value, 64)).find(Boolean);
  if (echoed && squeeze(echoed) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const outcomes = reply.esiti ?? [];
  if (!Array.isArray(outcomes) || outcomes.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of outcomes`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const outcome of outcomes) {
    if (!isRecord(outcome)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid outcome`);
    const description = text(outcome.descrizioneEsito, 200);
    if (!description) continue;
    const local = wallClock(outcome.dataEsito);
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid outcome time`);
    const code = outcomeType(outcome.idTipologiaEsito);
    const location = text(outcome.descrizioneDepositoEsito, 120);
    const key = JSON.stringify([local, code, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = (code ? pallexCodeStage(code) : undefined) ?? pallexWordingStage(description);
    const worded = mapped ? { stage: mapped, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page lists them; outcomes of one minute keep the reply's order.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const due = stage && SETTLED.has(stage) ? null : estimate(shipment);
  const town = text(shipment.localitaConsegna, 120);
  const weight = typeof shipment.pesoSpedizione === 'number' && shipment.pesoSpedizione > 0 && shipment.pesoSpedizione < 100_000
    ? shipment.pesoSpedizione : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: due,
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(town ? { receiver_address: town } : {}),
    events,
  };
}
