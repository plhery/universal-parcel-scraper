/**
 * Prindel, the courier that clears, carries and delivers SkyPostal's parcels in Colombia. Its tracking page finds
 * them under SkyPostal's own number, and needs no bot check, cookie or script: the steps are in the page itself.
 */
import { DateTime } from 'luxon';
import { IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { load } from '../../core/transport/html.js';
import { clean } from '../../core/transport/index.js';
import { normalizeSkypostalNumber, PROVIDER } from './parser.js';
import { skypostalMappedStage } from './status.js';

export const prindelPageUrl = (number: string) => `https://www.prindel.com.co/tracking/?code=${number}`;
// The site's page around the parcel is about 180 kilobytes.
export const PRINDEL_MAX_BYTES = 2 * 1024 * 1024;
const ZONE = 'America/Bogota';
const MAX_EVENTS = 100;

/**
 * SkyPostal's code and wording for each of Prindel's steps, as its own tracker relays them at the same second: a
 * history read from both, or from a provider that copies SkyPostal's, tells each step once.
 */
const STEPS: ReadonlyMap<string, readonly [code: string, wording: string]> = new Map([
  ['ingreso a cedi', ['TTC', 'TENDERED TO LOCAL CARRIER']],
  ['saliendo a ciudad destino', ['INT', 'IN TRANSIT']],
  ['en tránsito nacional', ['INT', 'IN TRANSIT']],
  ['ingreso cedi destino', ['PRS', 'PACKAGE RECEIVED AT TRANSIT STATION']],
  ['salida a ruta', ['OFD', 'OUT FOR DELIVERY']],
  ['solicitar cita o programar nuevo intento', ['CNA', 'CONSIGNEE NOT AVAILABLE']],
  ['cerrado', ['BSC', 'BUSINESS CLOSED']],
  ['dirección errada', ['ICA', 'INCORRECT / INCOMPLETE ADDRESS']],
  ['bloqueos o imposibilidad de entrega', ['DBC', 'DELAY BEYOND OUR CONTROL']],
  ['entregado', ['DEL', 'DELIVERED']],
]);
// Prindel takes the parcel from customs, released: SkyPostal's tracker leaves this step out, and the shared rules
// would read a collection.
const FROM_CUSTOMS = 'recogida en aduanas';

/** What a step of Prindel's page says in SkyPostal's terms; a step it does not relay keeps Prindel's words. */
export function prindelStep(title: string): Pick<CarrierEvent, 'description' | 'provider_code' | 'stage' | 'stage_source'> {
  const key = title.toLocaleLowerCase('es');
  const known = STEPS.get(key);
  if (known) return { description: known[1], provider_code: known[0], stage: skypostalMappedStage(known[0])!, stage_source: 'carrier_map' };
  if (key === FROM_CUSTOMS) return { description: title, stage: 'in_transit', stage_source: 'carrier_map' };
  const worded = classifyWording(title, 'in_transit');
  return { description: title, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) };
}

/** A step's line: its clock, in Colombia's time and to a fraction of a second, then its town. */
function clockAndTown(line: string): { local: string; town: string } {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:\s+(.*))?$/.exec(line);
  const local = match ? `${match[1]}T${match[2]}` : '';
  if (!match || DateTime.fromISO(local, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'Prindel returned an invalid step time');
  }
  // SkyPostal's places come in capitals, and Prindel writes one town both ways.
  return { local, town: (match[3] ?? '').toLocaleUpperCase('es') };
}

/** Prindel's tracking page for one of SkyPostal's numbers. */
export function readPrindel(html: string, raw: string): CarrierResult {
  const number = normalizeSkypostalNumber(raw);
  const $ = load(html);
  const block = $('.tracking_container').first();
  if (!block.length) {
    if (/^GU[IÍ]A NO ENCONTRADA$/i.test(clean($('.elementor-shortcode').first().text(), 100))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Prindel returned a page without its tracking block');
  }
  if (clean(block.find('h2').first().text(), 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Prindel answered for another parcel');
  const events = block.find('.single_track').toArray().map((row): CarrierEvent => {
    const title = clean($(row).find('.title').text(), 160);
    if (!title) throw new SchemaError(PROVIDER, 'Prindel returned a step without wording');
    const { local, town } = clockAndTown(clean($(row).find('.desc').text(), 160));
    return { time: isoTime(local, ZONE)!.iso, time_zone: ZONE, time_zone_basis: 'carrier', local_time: local,
      ...(town ? { location: town } : {}), ...prindelStep(title) };
    // Newest first, as the page lists them.
  }).sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Prindel lists the parcel without a step yet');
  const current = events.find((event) => event.stage);
  return {
    status: current ? languageStageStatus(current.stage as Stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.stage_source } : {}),
    last_status_text: events[0]!.description!,
    last_update: events[0]!.time!,
    expected_delivery: null,
    destination_country: 'CO',
    events: events.slice(0, MAX_EVENTS),
    // SkyPostal's own steps, from Miami to Colombia's customs, are not on Prindel's page.
    history_truncated: true,
  };
}
