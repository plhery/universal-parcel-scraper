/**
 * The guest tracker of Helgasys, Colombian warehouse and courier software for mailbox (casillero) and
 * forwarding firms that gives each firm its own host, `<tenant>.helgasys.com`. The firm's page,
 * `/consulta-estado/consulta-estado`, takes a seal number, a reference, a delivery carrier's guide or
 * the store tracking a mailbox parcel arrived under, and its script asks
 * `GET /consulta-estado/consultarEstadoTransportadorWSDOS?datos=<JSON>` on the same host, without a
 * session or token. The host answers the guide's record in JSON, served as `text/html`, or, for a
 * reference it holds nothing under, HTTP 404 with the sentence "No se encontró la referencia <ref>.".
 */
import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, firstOccurrence } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { helgasysStage, statusMap } from './status.js';

export interface HelgasysTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The firm's name in messages, when it is not the provider's. */
  readonly name?: string;
  /** The firm's host on the platform, as `smartcargo.helgasys.com`. */
  readonly host: string;
}

export interface HelgasysOptions { fetcher?: typeof fetch; readAt?: number }

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const DEFAULT_BUDGET_MS = 15_000;
// A record with its photos, tariff position and history is a few kilobytes.
const MAX_BYTES = 1_000_000;
// Every firm's rows are on the platform's clock, Bogotá's, wherever the scan happened.
const ZONE = 'America/Bogota';
// A seal number, a reference, a guide or a store tracking: letters, digits and dashes, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
// A firewall's, CDN's or bot check's page in place of the record.
const BLOCKED = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Security Check|403 Forbidden)|cf-chl|_Incapsula_Resource|Mod_Security/i;
// The search also finds a stored tracking that ends with the reference, as a FedEx label barcode ends
// with its tracking number; a reference this long is that parcel's.
const SUFFIX_MIN_LENGTH = 10;
// The delivery carriers the page's script opens a guide with, by the name the record gives them.
// "ENVIA AVEONLINE" is left out: its guide may be Aveonline's rather than Envía's.
const DELIVERY_CARRIERS: ReadonlyMap<string, string> = new Map([
  ['SERVIENTREGA COLOMBIA', 'servientrega'],
  ['TCC CARGO COLOMBIA', 'tcc-co'],
  ['COORDINADORA', 'coordinadora'],
]);
const DELIVERY_GUIDE = /^\d{6,20}$/;
const KILOGRAMS = /^\d{1,5}(?:\.\d{1,3})?$/;

const nameOf = (tenant: HelgasysTenant) => tenant.name ?? tenant.provider;
const reference = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '');

/** A reference for a Helgasys tracker, without spaces and in capitals: the search ignores case. */
export function normalizeHelgasysNumber(raw: string, tenant: HelgasysTenant): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? reference(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.provider, `Enter a ${nameOf(tenant)} guide or tracking number`);
  return number;
}

/** The firm's tracking page, which makes the search and reads a reference from its address. */
export function helgasysPageUrl(tenant: HelgasysTenant): string {
  return `https://${tenant.host}/consulta-estado/consulta-estado`;
}

/** The search the tracking page's script makes for one reference. */
export function helgasysSearchUrl(number: string, tenant: HelgasysTenant): string {
  const datos = JSON.stringify({
    transportadora: '', url_wsdl: false, usuario_ws: '', password_ws: '', url_consulta: '', nombre_ws: '',
    ws_consulta_guia: false, campo: number,
  });
  return `https://${tenant.host}/consulta-estado/consultarEstadoTransportadorWSDOS?${new URLSearchParams({ datos })}`;
}

/** Whether a body is the platform's sentence for a reference it holds nothing under, naming this one. */
export function isHelgasysNotFound(body: string, number: string): boolean {
  return body.trim().normalize('NFC') === `No se encontró la referencia ${number}.`;
}

/** Whether the record carries the reference asked: its seal, reference, delivery guide or store tracking. */
function carriesReference(record: Record<string, unknown>, number: string): boolean {
  const tracking = reference(record.tracking);
  return [record.Sello, record.Referencia, record.Guia_Servientrega, record.tracking].some((value) => reference(value) === number)
    || (number.length >= SUFFIX_MIN_LENGTH && tracking.length > number.length && tracking.endsWith(number));
}

/** The delivery carrier the page names with its guide, when it is one the catalog tracks. */
function deliveryHandoff(record: Record<string, unknown>): { carrier: string; number: string } | undefined {
  if (typeof record.url_transportadora !== 'string' || typeof record.descripcion_transportadora !== 'string') return undefined;
  const carrier = DELIVERY_CARRIERS.get(record.descripcion_transportadora.trim().toUpperCase());
  const number = reference(record.Guia_Servientrega);
  return carrier && DELIVERY_GUIDE.test(number) ? { carrier, number } : undefined;
}

/**
 * `Destino`, the destination the page shows, as "Paraguay - Asunción - Asunción": the country, the department and the
 * town. Only the country is read: the town may be that of the firm's branch.
 */
function destination(record: Record<string, unknown>): Pick<CarrierResult, 'destination_country'> {
  const parts = clean(record.Destino, 200).split(' - ').map((part) => part.trim());
  const country = parts.length === 3 ? countryCode(parts[0]!) : null;
  return country ? { destination_country: country } : {};
}

/** The weight in kilograms, which the record also gives in pounds. A guide nobody weighed has 0. */
function weight(record: Record<string, unknown>): Pick<CarrierResult, 'weight_kg'> {
  const written = clean(record.Peso_kg, 12);
  return KILOGRAMS.test(written) && Number(written) > 0 ? { weight_kg: Number(written) } : {};
}

/**
 * The reply of `consultarEstadoTransportadorWSDOS`: one guide's record, whose `Seguimiento` is a JSON
 * string of rows newest first, each with a Bogotá clock, the state's code and the firm's wording of it.
 * The row's place and remarks, the client, the photos and values beside them are not read.
 */
export function parseHelgasys(raw: string, number: string, tenant: HelgasysTenant, readAt = Date.now()): CarrierResult {
  const { provider } = tenant;
  const name = nameOf(tenant);
  if (BLOCKED.test(raw.slice(0, 64_000))) throw new ChallengeError(provider, `${name} requires verification`);
  let record: unknown;
  try {
    record = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (cause) {
    throw new SchemaError(provider, `${name} did not return tracking JSON`, { cause });
  }
  if (!isRecord(record) || typeof record.Estado_Envio !== 'string') throw new SchemaError(provider, `${name} did not return a guide record`);
  if (!carriesReference(record, number)) throw new IndeterminateError(provider, `${name} answered for another reference`);

  let rows: unknown = [];
  if (record.Seguimiento !== null && record.Seguimiento !== undefined) {
    if (typeof record.Seguimiento !== 'string') throw new SchemaError(provider, `${name} returned an invalid history`);
    try {
      rows = JSON.parse(record.Seguimiento);
    } catch (cause) {
      throw new SchemaError(provider, `${name} returned an invalid history`, { cause });
    }
  }
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${name} returned an invalid history`);
  const events = rows.map((row: unknown, index): { local: string; index: number; event: CarrierEvent } => {
    if (!isRecord(row) || typeof row.fecha !== 'string' || !CLOCK.test(row.fecha) || typeof row.estadoAlt !== 'string'
      || (row.estado !== undefined && row.estado !== null && typeof row.estado !== 'string')) {
      throw new SchemaError(provider, `${name} returned a malformed state`);
    }
    const local = row.fecha.replace(' ', 'T');
    const instant = firstOccurrence(DateTime.fromISO(local, { zone: ZONE }));
    if (!instant.isValid) throw new SchemaError(provider, `${name} returned an invalid state date`);
    const code = typeof row.estado === 'string' ? row.estado.trim() : '';
    const description = row.estadoAlt.trim() || code;
    if (!description) throw new SchemaError(provider, `${name} returned a state without wording`);
    const stage = code ? helgasysStage(code) : undefined;
    return { local, index, event: {
      // A clock ahead of the read is not yet an instant.
      ...(instant.toMillis() <= readAt + CLOCK_SKEW_MS
        ? { time: instant.toISO({ suppressMilliseconds: true }), time_zone: ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local,
      description,
      ...(code ? { provider_code: code } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    } };
  }).sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : left.index - right.index))
    .map(({ event }) => event);

  const handoff = deliveryHandoff(record);
  const delivery = handoff ? { delivery_carrier: handoff.carrier, delivery_tracking_number: handoff.number } : {};
  const latest = events[0];
  if (!latest) {
    throw new NoHistoryError(provider, `${name} lists the guide without dated states`, {
      reason: 'listed', ...(handoff ? { deliveryCarrier: handoff.carrier, deliveryTrackingNumber: handoff.number } : {}),
    });
  }
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...destination(record),
    ...weight(record),
    ...delivery,
    events,
  };
}

/** One search on the firm's host, as its tracking page makes it. */
export async function readHelgasys(number: string, tenant: HelgasysTenant, options: HelgasysOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  const { bytes, response } = await fetchBounded(helgasysSearchUrl(number, tenant), {
    headers: { Accept: 'application/json, text/plain, */*', Referer: helgasysPageUrl(tenant), 'User-Agent': BROWSER_USER_AGENT },
    signal,
  }, { provider, fetcher: options.fetcher, timeoutMs, maxBytes: MAX_BYTES, allowHttpStatuses: [404] });
  const body = decodeText(bytes);
  if (response.status === 404) {
    // Only the platform's sentence naming the reference asked is a missing guide; any other 404 is not.
    if (isHelgasysNotFound(body, number)) throw new NotFoundError(provider);
    throw new SchemaError(provider, `${nameOf(tenant)} did not answer the guide search`, { status: 404 });
  }
  return parseHelgasys(body, number, tenant, options.readAt);
}

/**
 * The adapter of a firm that tracks its guides on its own Helgasys host. No recognition: no detection
 * rule offers these firms for their references, so preflight never asks them.
 */
export const helgasysAdapter = (tenant: HelgasysTenant): AdapterFactory => (environment) => ({
  id: tenant.carrier,
  recordsSteps: true,
  steps: ['direct'],
  async track(input, context: TrackingContext = {}) {
    const number = normalizeHelgasysNumber(input.number, tenant);
    return runSteps({
      carrier: tenant.carrier, recorder: environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS,
    }, [{
      id: 'direct',
      run: ({ signal, remainingMs }) => readHelgasys(number, tenant, { fetcher: environment.fetcher }, signal, remainingMs),
    }]);
  },
});
