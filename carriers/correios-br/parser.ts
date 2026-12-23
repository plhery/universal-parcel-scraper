import { DateTime, IANAZone } from 'luxon';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay, lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { hasSeveralClocks, mainZone } from '../../places/zones.js';
import { CORREIOS_WAY_BACK, classifyCorreiosScan } from './status.js';

export function normalizeCorreiosNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) || !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError('Correios', 'Correios requires a valid postal S10 tracking number');
  }
  return number;
}

export function isCorreiosCaptchaError(payload: unknown): boolean {
  return isRecord(payload) && (payload.erro === true || payload.erro === 'true')
    && clean(payload.mensagem, 100).toLowerCase() === 'captcha inválido';
}

type ScanClock = Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> & { local_time?: string; provider_time_text?: string };

/**
 * A row's clock. `abroad` is the zone of the sending post's country for a row there, null when
 * that country keeps several clocks: Correios writes such a row on that post's wall clock and
 * labels it with Brasília's zone, so its own zone is not read.
 */
function scanClock(value: unknown, abroad?: string | null, basis = 'place'): ScanClock {
  const raw = clean(isRecord(value) ? value.date : value, 64);
  const digits = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.\d{1,6})?$/.exec(raw)?.[1];
  const wall = digits ? DateTime.fromFormat(digits, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' }) : null;
  if (!wall?.isValid) return raw ? { provider_time_text: raw } : {};
  const local = wall.toISO({ includeOffset: false, suppressMilliseconds: true });
  const stated = isRecord(value) && value.timezone_type === 3 ? clean(value.timezone, 64) : '';
  // Correios labels relayed origin clocks with Brasília's zone. Preserve any other stated zone.
  if (stated !== 'America/Sao_Paulo') abroad = undefined;
  const zone = abroad === undefined ? stated : abroad ?? '';
  if (!zone || !IANAZone.isValidZone(zone)) return { local_time: local };
  // Use the explicit per-row zone only when its clock exists uniquely. Do not
  // silently shift a nonexistent DST clock or choose between repeated clocks.
  const zoned = firstOccurrence(DateTime.fromFormat(digits!, 'yyyy-MM-dd HH:mm:ss', { zone }));
  if (!zoned.isValid || zoned.toFormat('yyyy-MM-dd HH:mm:ss') !== digits || zoned.getPossibleOffsets().length !== 1) {
    return { local_time: local };
  }
  const time = zoned.toISO({ suppressMilliseconds: true });
  return abroad === undefined ? { time } : { time, local_time: local, time_zone: zone, time_zone_basis: basis };
}

// The sending post's rows for mail from abroad: its posting and its office of exchange.
const ABROAD = /^(?:PO\/\d{2}|PAR\/18)$/;
// Its dispatch to Brazil, a transfer listed without a Brazilian unit before the item's first scan in Brazil. China
// Post's history shows its dispatch at that wall clock; on Brasília's clock it would lie hours ahead when first listed.
const TRANSFERS = new Set(['RO/01', 'DO/01']);
// Customs' review of the declaration: the recipient's tax number asked for or under review, the information sent to
// customs, the product's classification and the import authorized, with or without its taxes due. Correios does it in Brazil,
// at the unit it names, while the item may still be with the sending post, so these rows do not show the item reached Brazil.
const DECLARATION_REVIEW = new Set(['FC/16', 'PAR/12', 'PAR/21', 'FC/40', 'PAR/07', 'PAR/17']);
// The information sent to customs ("Informações enviadas para análise da autoridade aduaneira"). Before the item reaches
// Brazil it is the declaration sent ahead of an import, not a hold: registered, or transit once the item has moved.
const DECLARATION_SENT = 'PAR/21';

// Brazil's states and federal district. A unit's state reads as a country on its own: Paraná as Puerto Rico,
// Espírito Santo as Spain, Pará as Panama.
const STATES = new Set(['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI',
  'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO']);

/** The Brazilian unit a row names, as "city, state, BR", or empty. */
function unitPlace(row: JsonObject): string {
  const address = isRecord(row.unidade) && isRecord(row.unidade.endereco) ? row.unidade.endereco : null;
  if (!address) return '';
  const state = clean(address.uf, 8);
  return [clean(address.cidade, 100), state, STATES.has(state.toUpperCase()) ? 'BR' : ''].filter(Boolean).join(', ');
}

// An item waiting to be collected: at the address the scan gives, or in a post office box.
const WAITING = new Set(['LDI/01', 'LDI/02', 'LDI/03']);

/**
 * Where an item waits to be collected, or was collected, as the portal shows it under its newest waiting scan:
 * the unit's name, then its address. Empty when the row names no more than the town, the scan's place already.
 */
function pickupPoint(rows: readonly unknown[]): string {
  const row = rows.find((candidate) => isRecord(candidate) && WAITING.has(`${clean(candidate.codigo, 8)}/${clean(candidate.tipo, 8)}`));
  if (!isRecord(row) || !isRecord(row.unidade)) return '';
  const name = clean(row.unidade.nome, 120);
  const address = isRecord(row.unidade.endereco) ? row.unidade.endereco : {};
  const road = clean(address.logradouro, 160);
  if (!name && !road) return '';
  const street = road ? [road, clean(address.numero, 20)].filter(Boolean).join(', ') : '';
  const complement = road ? clean(address.complemento, 80) : '';
  const place = [[street, complement].filter(Boolean).join(' - '), clean(address.bairro, 100),
    [clean(address.cidade, 100), clean(address.uf, 8)].filter(Boolean).join(' - '), cleanScalar(address.codigoPostal, 12)].filter(Boolean).join(', ');
  return [name, place].filter(Boolean).join('\n');
}

// The portal shows its delivery forecast only for an object in transit
// (situacao T) that it does not mark as late. An object on its way back has none.
function expectedDay(payload: JsonObject, latest: CarrierEvent): string | null {
  if (payload.situacao !== 'T' || payload.atrasado === true || latest.return_state) return null;
  if (latest.stage && ['delivered', 'returned', 'ready_for_pickup'].includes(latest.stage)) return null;
  const day = DateTime.fromFormat(paddedDate(clean(payload.dtPrevista, 16)), 'dd/MM/yyyy', { zone: 'UTC' });
  return day.isValid ? day.toISODate() : null;
}

const POSTINGS = new Set(['PO/01', 'PO/09']);
// Stages that come before the item moves: a label issued, the item posted.
const UNMOVED = new Set<string | undefined>([undefined, 'pending', 'registered', 'accepted']);

/**
 * A posting listed once the item has moved on is the item moving on, not its
 * acceptance. Mail from abroad can list the sending post's posting twice, the
 * second time when that post dispatched the item. An import Correios numbers
 * itself (`NN…BR`) lists the declaration sent to customs first, often after
 * the shipper's export clearance, and its posting when the shipper hands it
 * to the airline abroad. That declaration, listed ahead of the item's arrival,
 * is registered when it comes first and transit after a posting. Events are
 * newest first.
 */
function laterPostingsInTransit(events: CarrierEvent[], declaredAhead: ReadonlySet<CarrierEvent>): void {
  let moved = false;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    const posting = POSTINGS.has(event.provider_code ?? '');
    const declared = declaredAhead.has(event);
    if ((posting || declared) && moved) events[index] = { ...event, stage: 'in_transit' };
    moved ||= posting || declared || !UNMOVED.has(event.stage);
  }
}

// "Favor desconsiderar a informação anterior": the scan before it, a second or so earlier, does not count.
const WITHDRAWAL = 'EST/11';

/** A withdrawal puts the item back where it was before the scan it withdraws. Events are newest first. */
function withdrawnScansUndone(events: CarrierEvent[]): void {
  for (let index = events.length - 1; index >= 0; index--) {
    if (events[index]!.provider_code !== WITHDRAWAL) continue;
    const before = events.slice(index + 2).find((event) => event.stage);
    // A withdrawn start of the way back calls the return off.
    const state = before?.return_state ?? (events[index + 1]?.return_state ? 'called_off' : undefined);
    if (before) events[index] = { ...events[index]!, stage: before.stage, ...(state ? { return_state: state } : {}) };
  }
}

export function parseCorreios(payload: unknown, number: string, requestBound = false): CarrierResult {
  const requested = normalizeCorreiosNumber(number);
  if (!isRecord(payload)) throw new SchemaError('Correios');
  if (payload.erro === true || payload.erro === 'true') {
    const message = typeof payload.mensagem === 'string' ? clean(payload.mensagem
      .replace(/\b[A-Z]{2}[\s.-]*(?:\d[\s.-]*){9}[A-Z]{2}\b/gi, '[redacted]')
      .replace(/[\w.!#$%&'*+/=?^\x60{|}~-]+@[\w.-]+/g, '[redacted]'), 200) : '';
    const detail = message ? `Correios: ${message}` : 'Correios returned an inconclusive tracking response';
    if (isCorreiosCaptchaError(payload)) throw new ChallengeError('Correios', detail);
    // An echoed identity takes precedence; otherwise only the bound single-object query can prove absence.
    const bound = payload.codObjeto === undefined ? requestBound : payload.codObjeto === requested;
    // "Objeto não encontrado." and "Não localizamos informações para o código informado. Verifique se o código foi
    // digitado corretamente. Se o objeto foi postado recentemente…" both say the portal knows no such object.
    if (bound && /^(?:objeto não encontrado\.?$|não localizamos informações para o código informado\.)/i.test(message)) {
      throw new NotFoundError('Correios', detail);
    }
    throw new IndeterminateError('Correios', detail);
  }
  if (payload.codObjeto !== requested) throw new SchemaError('Correios', 'Correios returned a different tracking object');
  if (!Array.isArray(payload.eventos) || payload.eventos.length > 500) throw new SchemaError('Correios');
  // Mail from abroad keeps the S10 number of the post that sent it, whose country ends it.
  const origin = requested.slice(-2);
  // A country of several clocks gives its main one, the sending post's own: a wall clock left alone would be dated on
  // Brasília's after the parser.
  const originZone = origin === 'BR' ? undefined : mainZone(origin);
  const originBasis = hasSeveralClocks(origin) ? 'carrier' : 'place';
  const events: CarrierEvent[] = [];
  const declaredAhead = new Set<CarrierEvent>();
  const seen = new Set<string>();
  // Rows are newest first: those after the oldest row naming a Brazilian unit come before the item reached Brazil. A
  // review of the declaration is no such row.
  let inBrazil = -1;
  // The portal shows a collection limit under the scan that gives one. A limit older than another movement was for an
  // earlier wait.
  let waiting = true;
  let limit = '';
  payload.eventos.forEach((row, index) => {
    if (isRecord(row) && unitPlace(row) && !DECLARATION_REVIEW.has(`${clean(row.codigo, 8)}/${clean(row.tipo, 8)}`)) inBrazil = index;
  });
  for (const [index, row] of payload.eventos.entries()) {
    if (!isRecord(row)) throw new SchemaError('Correios', 'Correios returned an incomplete scan');
    const code = clean(row.codigo, 8);
    const subtype = clean(row.tipo, 8);
    const description = clean(row.descricao, 500);
    if (!/^[A-Z]{2,4}$/.test(code) || !/^\d{2}$/.test(subtype) || !description) throw new SchemaError('Correios', 'Correios returned an incomplete scan');
    const providerCode = `${code}/${subtype}`;
    const location = unitPlace(row);
    // A wording that ends where the unit goes, "Objeto recebido em", reads without it when the reply names no unit.
    const shown = location ? description : description.replace(/\s+em$/, '');
    const sent = !location && index > inBrazil && (ABROAD.test(providerCode) || TRANSFERS.has(providerCode));
    const clock = scanClock(row.dtHrCriado, sent ? originZone : undefined, originBasis);
    const mapped = classifyCorreiosScan(providerCode, description);
    if (mapped?.stage && mapped.stage !== 'ready_for_pickup') waiting = false;
    if (waiting) limit ||= clean(row.dataLimiteRetirada, 40);
    const key = `${clock.time ?? clock.local_time ?? clock.provider_time_text ?? ''}\u0000${providerCode}\u0000${shown}\u0000${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ahead = providerCode === DECLARATION_SENT && index > inBrazil;
    const stage = ahead ? 'registered' : mapped?.stage;
    const event: CarrierEvent = { description: shown, provider_code: providerCode, ...clock, ...(location ? { location } : {}), ...(stage ? { stage } : {}),
      ...(CORREIOS_WAY_BACK.has(providerCode) ? { return_state: 'under_way' as const } : {}) };
    if (ahead) declaredAhead.add(event);
    events.push(event);
  }
  if (!events.length) throw new IndeterminateError('Correios', 'Correios returned no tracking scans');
  laterPostingsInTransit(events, declaredAhead);
  withdrawnScansUndone(events);
  // The single-object response is newest first. Keep unresolved clocks there.
  const latest = events[0]!;
  const mapped = classifyCorreiosScan(latest.provider_code ?? '', latest.description ?? '');
  const recipient = payload.eventos.map(row => (isRecord(row) ? clean(row.destinatario, 160) : '')).find(name => /\p{L}/u.test(name));
  const service = isRecord(payload.tipoPostal) ? clean(payload.tipoPostal.categoria, 80) : '';
  const status = latest.stage === 'registered' ? 'pending'
    : mapped?.status ?? (latest.stage ? languageStageStatus(latest.stage as Stage) : 'unknown');
  const pickup = lastMovement(events) === 'ready_for_pickup' ? pickupPoint(payload.eventos) : '';
  // The portal writes "Recebido por: <first name>" under the delivery scan.
  const signer = mapped?.status === 'delivered'
    ? payload.eventos.map((row) => isRecord(row) ? clean(row.primeiroNomeRecebedor, 100) : '').find(Boolean) : undefined;
  return { status, ...(latest.stage ? { current_stage: latest.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: expectedDay(payload, latest), ...(mapped?.status === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(recipient ? { receiver_name: recipient } : {}), ...(signer ? { signed_by: signer } : {}), ...(pickup ? { pickup_point: pickup } : {}),
    ...collectByDay(latest.stage, limit), ...(service ? { service_name: service } : {}), events: events.slice(0, 100) };
}
