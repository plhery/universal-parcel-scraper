// @vitest-environment node
import { readFileSync } from 'node:fs';
import timers from 'node:timers/promises';
import { DateTime } from 'luxon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrawlClient } from '../../core/transport/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import type { CarrierResult } from '../../core/result/index.js';
import { fillPartialAnswer } from '../../core/result/partial.js';
import { carrierErrorKind, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError } from '../../core/errors/index.js';
import type { LookupRecord, StepRecord, StepRecorder } from '../../core/telemetry/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { ParcelsAppTracker, parseParcelsAppHtml, parseParcelsAppResponse } from './adapter.js';
import type { ParcelsAppHttpClient } from './http.js';
import { withParcelsAppPage } from '../../testing/parcelsAppPage.js';

const number = 'ZZ12345678900';
const API = 'https://parcelsapp.com/api/v2/parcels';
const announced = JSON.parse(readFileSync(new URL('./fixtures/announced.json', import.meta.url), 'utf8')) as { states: unknown[] };
const undatedLeg = JSON.parse(readFileSync(new URL('./fixtures/undated-leg.json', import.meta.url), 'utf8')) as { carriers: string[]; states: Record<string, unknown>[] };

/** The result table the page renders; the API reply itself carries no number. */
const identity = (value = number) => `<div class="tracking-info"><div class="parcel"><table class="parcel-attributes"><tr><td>Tracking number</td><td>${value}</td></tr></table></div></div>`;
const rendered = (rows: string) => identity().replace('</table>', `</table><ul class="events">${rows}</ul>`);
const row = (date: string, time: string, description: string) =>
  `<li class="event"><div class="event-time"><strong>${date}</strong><span>${time}</span></div><div class="event-content"><strong>${description}</strong></div></li>`;
const carrierRow = (date: string, time: string, description: string, carrier: string) =>
  `<li class="event"><div class="event-time"><strong>${date}</strong><span>${time}</span></div><div class="event-content"><strong>${description}</strong><div class="carrier"><div class="courier-icon"></div> ${carrier} </div></div></li>`;

it("reads Chronopost's scan at a partner depot on the depot's clock, by Chronopost's map, without the pickup point appended to its place", () => {
  const depot = 'Agence Example Town - PT (depot 0001)';
  const result = parseParcelsAppResponse({ carriers: ['Chronopost France'], states: [
    { date: '2026-12-04T00:01:00Z', status: "Colis en cours d'acheminement", carrier: 0, location: `${depot} Commentaire : Chargement au départ du site` },
    { date: '2026-12-03T11:05:00Z', status: 'Colis remis par le relais Pickup au chauffeur', carrier: 0,
      location: `${depot} Point de proximité : Relais CHRONOPOST Point de retrait : EXAMPLE SHOP - 1 EXAMPLE STREET - 0000-000 - EXAMPLE TOWN - PT` },
    { date: '2026-12-02T17:46:00Z', status: "Colis déposé par l'expéditeur", carrier: 0, location: 'Agence Example Ville - FR (depot 0002)' },
  ] }, number, identity());
  // Portugal is an hour behind Paris: the depot's wall clock is its instant there, as Chronopost's own answer dates it.
  expect(result.events).toMatchObject([
    { time: '2026-12-04T00:01:00.000Z', time_zone: 'Europe/Lisbon', stage: 'in_transit', location: depot },
    { time: '2026-12-03T11:05:00.000Z', time_zone: 'Europe/Lisbon', stage: 'accepted', stage_source: 'carrier_map', location: depot },
    { time: '2026-12-02T16:46:00.000Z', time_zone: 'Europe/Paris', stage: 'accepted', stage_source: 'carrier_map', location: 'Agence Example Ville - FR (depot 0002)' },
  ]);
});

it("reads DSV's milestones as DSV's own answer does: by its date types, without its planned dates, on their place's clock", () => {
  // A synthetic number in the layout of the shipment ids myDSV gives a Suzhou booking.
  const dsv = 'SZH7305918';
  const result = parseParcelsAppResponse({ carriers: ['DSV'], states: [
    { date: '2026-12-16T16:50:00Z', status: 'Estimated pickup', carrier: 0, location: 'SUZHOU, China' },
    { date: '2026-12-16T14:03:00Z', status: 'Actual pickup', carrier: 0, location: 'SUZHOU, China' },
    { date: '2026-12-16T00:00:00Z', status: 'Booking', carrier: 0 },
  ] }, dsv, identity(dsv));
  // myDSV's own answer dates the pickup 14:03 at +08:00 and the booking by its day; read on DSV's Copenhagen clock, the
  // pickup came seven hours late, and the estimated pickup after it set the parcel's newest scan.
  expect(result).toMatchObject({ discovered_carrier: 'dsv', current_stage: 'accepted' });
  expect(result.events).toMatchObject([
    { time: '2026-12-16T06:03:00.000Z', time_zone: 'Asia/Shanghai', description: 'Actual pickup', stage: 'accepted', stage_source: 'carrier_map' },
    { local_time: '2026-12-16', description: 'Booking', stage: 'registered', stage_source: 'carrier_map' },
  ]);
  expect(result.events).toHaveLength(2);
  expect(result.events![1]).not.toHaveProperty('time');
});

it("reads GEODIS's scans under the English labels ParcelsApp gives them, as GEODIS's map does", () => {
  const geodis = '1G123GEODIS0';
  const result = parseParcelsAppResponse({ carriers: ['GEODIS E-space'], states: [
    { date: '2026-05-20T13:22:50Z', status: 'Delivery in progress', carrier: 0 },
    { date: '2026-05-20T08:21:26Z', status: 'On delivery. Scheduled delivery date: 05/20/2026', carrier: 0 },
    { date: '2026-05-19T05:15:59Z', status: 'Delivery impossible', carrier: 0 },
    { date: '2026-05-18T14:22:09Z', status: 'Scheduled delivery. Estimated delivery date: 05/19/2026', carrier: 0 },
    { date: '2026-05-16T13:17:23Z', status: 'Delivery postponed', carrier: 0 },
    { date: '2026-05-16T10:12:19Z', status: 'On-going', carrier: 0 },
    { date: '2026-05-15T21:04:13Z', status: 'On going', carrier: 0 },
    { date: '2026-05-15T16:03:15Z', status: 'Handled', carrier: 0 },
  ] }, geodis, identity(geodis));
  expect(result).toMatchObject({ discovered_carrier: 'geodis', current_stage: 'out_for_delivery' });
  expect(result.events!.map(({ stage }) => stage)).toEqual(['out_for_delivery', 'out_for_delivery', 'failed_attempt',
    'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit']);
  expect(result.events![1]).toMatchObject({ description: 'On delivery. Scheduled delivery date: 05/20/2026', stage_source: 'carrier_map' });
});

it("reads APC's own facility scans on their UTC label and a partner's scan it relays on its place's clock, as APC's own answer does", () => {
  // A synthetic number in APC's own layout.
  const apc = '12345P0000000000000001';
  const result = parseParcelsAppResponse({ carriers: ['APC Postal Logistics'], states: [
    { date: '2026-02-08T09:15:00Z', status: 'On the way.', carrier: 0 },
    { date: '2026-02-07T00:43:00Z', status: 'On the way.', carrier: 0, location: 'Northampton, GB' },
    { date: '2026-02-02T03:20:00Z', status: 'Departed APC facility, on the way.', carrier: 0, location: 'Bell, CA, US' },
    { date: '2026-02-01T18:05:00Z', status: 'Arrived at APC.', carrier: 0, location: 'Bell, CA, US' },
  ] }, apc, identity(apc));
  // APC stamps its facility scans in UTC and a partner's +00:00 over its wall clock; read on New York's clock, APC's home, each
  // came five hours late.
  expect(result).toMatchObject({ discovered_carrier: 'apc-postal-logistics' });
  expect(result.events).toMatchObject([
    { local_time: '2026-02-08T09:15:00.000', description: 'On the way.' },
    { time: '2026-02-07T00:43:00.000Z', time_zone: 'Europe/London', description: 'On the way.' },
    { time: '2026-02-02T03:20:00.000Z', description: 'Departed APC facility, on the way.' },
    { time: '2026-02-01T18:05:00.000Z', description: 'Arrived at APC.' },
  ]);
  expect(result.events![0]).not.toHaveProperty('time');
});

it("names Xinshu's rows by ParcelsApp's own slug, not by the Melbourne line its name matches, and reads them as Xinshu's tracker does", () => {
  // A synthetic number in Xinshu's own layout, and its rows in the line to Europe's layout.
  const xinshu = 'XSECN0000000000YQ';
  const result = parseParcelsAppResponse({ carriers: ['XD Express', 'GLS'],
    services: [{ slug: 'xs-express', name: 'XD Express' }, { slug: 'gls', name: 'GLS', isFinished: true }], states: [
      { date: '2026-11-12T09:30:00+00:00', carrier: 0, status: 'Parcel is leaving Airport, Parcel Leaving Port' },
      { date: '2026-11-12T09:30:00+00:00', carrier: 0, status: 'InTransit, Parcel is leaving Airport, Parcel Leaving Port' },
      { date: '2026-11-11T03:20:40+00:00', carrier: 0, status: 'Parcel departure in Sample Sorting Centre.', location: 'Shenzhen' },
      { date: '2026-11-10T14:15:30+00:00', carrier: 0, status: 'DataReceived, Parcel Data Received' },
    ] }, xinshu, identity(xinshu));
  expect(result).toMatchObject({ discovered_carrier: 'xs-express', reported_carriers: ['Xinshu Logistics', 'GLS'] });
  // Its rows to the second are on its platform's Beijing clock; a partner's row to the minute keeps its wall clock, and the
  // copy after the partner's kind of event is the same row. Read on Melbourne's clock, each came three hours early.
  expect(result.events).toMatchObject([
    { local_time: '2026-11-12T09:30:00.000', description: 'Parcel is leaving Airport, Parcel Leaving Port', stage: 'in_transit' },
    { time: '2026-11-10T19:20:40.000Z', time_zone: 'Asia/Shanghai' },
    { time: '2026-11-10T06:15:30.000Z', time_zone: 'Asia/Shanghai', description: 'Parcel Data Received', stage: 'registered' },
  ]);
  expect(result.events).toHaveLength(3);
  expect(result.events![0]).not.toHaveProperty('time');
});

it("reads CN Express's scans in South Africa on South Africa's clock, as its own tracker states their offset, and the rest on Beijing's", () => {
  const result = parseParcelsAppResponse({ carriers: ['CN Express Intl'], states: [
    { date: '2026-12-06T13:21:18Z', status: 'Released', carrier: 0, location: 'Johannesburg' },
    { date: '2026-12-05T01:00:00Z', status: 'Departed', carrier: 0, location: 'Guangzhou' },
    { date: '2026-12-04T23:00:00Z', status: 'Received', carrier: 0 },
    { date: '2026-12-04T10:47:45Z', status: 'Order Created - We have been notified of your order', carrier: 0, location: 'Johannesburg' },
  ] }, number, identity());
  // CN Express's own reply dates the order record 10:47:45 at GMT+02:00; read on Beijing's clock it came six hours early.
  expect(result.events?.map(({ time, time_zone }) => [time, time_zone])).toEqual([
    ['2026-12-06T11:21:18.000Z', 'Africa/Johannesburg'],
    ['2026-12-04T17:00:00.000Z', 'Asia/Shanghai'],
    ['2026-12-04T15:00:00.000Z', 'Asia/Shanghai'],
    ['2026-12-04T08:47:45.000Z', 'Africa/Johannesburg'],
  ]);
});

it('keeps scan locations from the API while excluding a delivery-service label and Posti\'s "abroad"', () => {
  const parse = (location: unknown) => parseParcelsAppResponse({
    carriers: ['Chronopost'], states: [{ date: '2026-07-12T10:15:00Z', status: 'In transit', carrier: 0, location }],
  }, number, identity()).events?.[0];
  expect(parse('  Example   Sorting Centre, France  ')?.location).toBe('Example Sorting Centre, France');
  expect(parse('France')?.location).toBe('France');
  // A Post Office branch's postcode, which Royal Mail appends in brackets, is a part of its place; other brackets stay.
  expect(parse('Example Post Office [ZZ9 9ZZ]')?.location).toBe('Example Post Office, ZZ9 9ZZ');
  expect(parse('Example DO [Main]')?.location).toBe('Example DO [Main]');
  // A posting office's postcode given alone names its country at most.
  expect(parse('PL99999')?.location).toBe('Poland');
  expect(parse('LV-9999')?.location).toBe('Latvia');
  for (const location of ['99999', '999999', 'ZZ99999', 'EU9999']) expect(parse(location), location).not.toHaveProperty('location');
  expect(parse('ZTO9999')?.location).toBe('ZTO9999');
  for (const location of [undefined, '', 'Type de livraison : Livraison Standard', 'ULKOMAILLA', ['France'], { city: 'Example City' }]) {
    expect(parse(location)).not.toHaveProperty('location');
  }
  // Labels that name no place, and the words before a depot's town.
  for (const location of ['US, SYSTEM, SYSTEM', 'SYSTEM', 'SYSTEM, US', 'SYSTEM, [US]', 'UNI DATA CENTER', 'Linehaul Agent', 'Centro Di Smistamento - Hub',
    'International Postal System', '目的国', 'Aramex Update', 'PostNord', 'Web Services', 'CHRONOPOST NETWORKS']) {
    expect(parse(location), location).not.toHaveProperty('location');
  }
  // The sender Chronopost files its preparation scan under is no place either.
  const prepared = parseParcelsAppResponse({ carriers: ['Chronopost'], states: [
    { date: '2026-07-12T10:15:00Z', status: "Colis en cours de préparation chez l'expéditeur", carrier: 0, location: 'EXAMPLE SHOP SARL' },
  ] }, number, identity()).events?.[0];
  expect(prepared).toMatchObject({ stage: 'registered' });
  expect(prepared).not.toHaveProperty('location');
  // Singapore Post's status titles, given where the place belongs with the country they concern.
  for (const location of ['Despatched to overseas (Country code: AM)', 'Arrival at Destination Post (Country: AM)',
    'Arrival at Processing Center (Country code: AM)']) {
    expect(parse(location), location).not.toHaveProperty('location');
  }
  expect(parse('Example Town (Example Region)')?.location).toBe('Example Town (Example Region)');
  expect(parse('from the operational headquarters in EXAMPLE TOWN (Example Region)')?.location).toBe('EXAMPLE TOWN (Example Region)');
  expect(parse('dalla sede operativa di EXAMPLE TOWN (XX)')?.location).toBe('EXAMPLE TOWN (XX)');
  // CTT's number and kind before a site's name go.
  expect(parse('009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO')?.location).toBe('CENTRO DE TRATAMIENTO ADUANERO');
  // Correios Brazil's "País" label before a unit abroad, translated.
  expect(parse('Country, EXAMPLELAND')?.location).toBe('EXAMPLELAND');
  expect(parse('Country, International Treatment Unit')?.location).toBe('International Treatment Unit');
  expect(parse('País - EXAMPLELAND')?.location).toBe('EXAMPLELAND');
  expect(parse('Country Club Road, Example City')?.location).toBe('Country Club Road, Example City');
  // Correios Brazil's sentence for a step gives the unit it left; its own system names no place.
  expect(parse('de Agência dos Correios, EXAMPLE TOWN - SP para Unidade de Tratamento, SAMPLEVILLE - SP')?.location).toBe('Agência dos Correios, EXAMPLE TOWN - SP');
  expect(parse('de CHINA')?.location).toBe('CHINA');
  expect(parse('de INTERFACE DO SISTEMA, BR')).not.toHaveProperty('location');
  expect(parse('DE SOTO, IL')?.location).toBe('DE SOTO, IL');
  // Chronopost's pickup point as the place: its town, without its street.
  expect(parse('Point de retrait : EXAMPLE SHOP - 1 EXAMPLE STREET - 00000 - EXAMPLE TOWN - FR')?.location).toBe('EXAMPLE TOWN - FR');
  for (const location of ['Example System Park, US', 'Centro Di Smistamento Example Town', 'Example Data Center Road, Example City']) {
    expect(parse(location)?.location).toBe(location);
  }
  // The destination's country a line appends to its warehouse in China, and a country given twice.
  expect(parse('广州,US')?.location).toBe('广州');
  expect(parse('Shanghai, United States')?.location).toBe('Shanghai');
  expect(parse('Example City, Guangdong, GB')?.location).toBe('Example City, Guangdong');
  expect(parse('Example State, United States, United States')?.location).toBe('Example State, United States');
  for (const location of ['Shanghai, China', '示例市,TW', '東京, JP', 'Example City,UNITED STATES', 'Luxembourg, Luxembourg', 'Example City, IN, US']) {
    expect(parse(location)?.location).toBe(location);
  }
  // A part given twice in a row, read once, unless it is the country after a town of its name.
  expect(parse('SH,SH,CN')?.location).toBe('SH, CN');
  expect(parse('EXAMPLE TOWN, Example Town, DE')?.location).toBe('EXAMPLE TOWN, DE');
  expect(parse('Mexico, Mexico')?.location).toBe('Mexico, Mexico');
  expect(parse('00000,00000')).not.toHaveProperty('location');
  // A town given again as its region, spaced, before the letters that end the place.
  expect(parse('Exampleton Exampleton Gb')?.location).toBe('Exampleton Gb');
  expect(parse('New Example New Example Us')?.location).toBe('New Example Us');
  for (const location of ['Wagga Wagga Au', 'Exampleton Exampleshire Gb', 'Example Town Va', 'Example Example', 'Example Example Wa', 'Example Example Example Kr']) {
    expect(parse(location)?.location).toBe(location);
  }
});

it('keeps the reported wording and place when another carrier repeats a delivery in its own words without a location', () => {
  const result = parseParcelsAppResponse({ carriers: ['Chronopost', 'DHL'], states: [
    { date: '2026-07-12T10:15:00Z', status: 'Livraison effectuée', carrier: 0, location: 'Example Sorting Centre, France' },
    { date: '2026-07-12T10:15:00Z', status: 'Delivered', carrier: 1 },
  ] }, number, identity(), 'Europe/Paris');
  expect(result.events).toHaveLength(1);
  expect(result.events?.[0]).toMatchObject({ description: 'Livraison effectuée', location: 'Example Sorting Centre, France' });
});

it("names each row's carrier when the reply names several, so another parcel's trip under the number fills no partial answer", () => {
  // A YunExpress parcel's rows beside the notice DHL Paket gave the same number (synthetic clocks and places).
  const notice = 'Die Sendung wurde elektronisch angekündigt';
  const states = [
    { date: '2026-11-23T10:33:17Z', status: 'Delivered.', carrier: 1, location: 'Example Town' },
    { date: '2026-11-20T18:55:17Z', status: 'In transit.', carrier: 1, location: 'Example Hub' },
    { date: '2026-11-14T03:10:01Z', status: notice, carrier: 0 },
    { date: '2026-11-14T02:30:06Z', status: 'Arrived at origin facility', carrier: 1 },
  ];
  const payload = { carriers: ['Deutsche Post - DHL Paket', 'Yun Express'], originCode: 'CN', destinationCode: 'DE', states };
  const named = (result: ReturnType<typeof parseParcelsAppResponse>) =>
    Object.fromEntries(result.events?.map((event) => [event.description, event.reporting_carrier]) ?? []);
  expect(named(parseParcelsAppResponse(payload, number, identity()))).toEqual({ 'Delivered.': 'Yun Express',
    'In transit.': 'Yun Express', [notice]: 'Deutsche Post - DHL Paket', 'Arrived at origin facility': 'Yun Express' });
  // The page names them the same way.
  const page = rendered([carrierRow('23 Nov 2026', '10:33', 'Delivered.', 'Yun Express'),
    carrierRow('14 Nov 2026', '03:10', notice, 'Deutsche Post - DHL Paket')].join(''));
  expect(named(parseParcelsAppHtml(page, number))).toEqual({ 'Delivered.': 'Yun Express', [notice]: 'Deutsche Post - DHL Paket' });
  // A reply naming one carrier leaves its rows to the parcel's.
  const alone = parseParcelsAppResponse({ ...payload, carriers: ['Yun Express'], states: states.filter((state) => state.carrier === 1)
    .map((state) => ({ ...state, carrier: 0 })) }, number, identity());
  expect(alone.events?.some((event) => 'reporting_carrier' in event)).toBe(false);
  // DHL's own notice alone, without the rows of YunExpress's parcel, is no fuller than DHL's answer.
  const label = { status: 'pending', last_status_text: notice, last_update: '2026-11-14T03:10:01Z',
    events: [{ time: '2026-11-14T03:10:01Z', description: notice, stage: 'registered' }] } satisfies CarrierResult;
  expect(fillPartialAnswer('dhl', number, label, parseParcelsAppResponse(payload, number, identity()))).toBeNull();
});

const captured = (data: unknown, overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  url: `https://parcelsapp.com/en/tracking/${number}`, html: identity(), statusCode: 200, tier: 3,
  capturedResponses: [{ url: API, body: JSON.stringify(data), status: 200, truncated: false, base64Encoded: false }],
  ...overrides,
}));

function tracker(fetcher: typeof fetch, trawlUrl = 'http://browser.test') {
  return new ParcelsAppTracker({ httpClient: null, trawl: new TrawlClient(trawlUrl, fetcher) });
}

describe('ParcelsApp YTO scans', () => {
  // YTO's scan types as ParcelsApp relays them, in Chinese or in its own translation.
  const labels = {
    chinese: ['揽收扫描', '装件入车扫描', '下车扫描', '派件扫描', '入柜|入库', 'PDA正常签收扫描', '退回件扫描'],
    english: ['Pickup scan', 'Load scan into vehicle', 'Get off scan', 'Delivery scan', 'In cabinet | In storage', 'PDA normal delivery scan', 'Return package scan'],
  };
  // ParcelsApp labels the scans' China wall clock as UTC.
  const states = (names: string[], order: number[]) => order.map((index, position) => ({
    date: `2026-05-0${position + 1}T18:00:00Z`, status: names[index], carrier: 0,
  })).reverse();
  const history = (language: keyof typeof labels, order: number[]) =>
    parseParcelsAppResponse({ carriers: ['YTO Express'], states: states(labels[language], order) }, number, identity());

  it('gives both label languages the same stages and stored wording', () => {
    const chinese = history('chinese', [0, 1, 2, 3, 4, 5]);
    expect(history('english', [0, 1, 2, 3, 4, 5]).events).toEqual(chinese.events);
    expect(chinese.events?.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(chinese).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(chinese.events?.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-05-06T10:00:00.000Z', 'Delivered', 'delivered'],
      ['2026-05-05T10:00:00.000Z', 'In a parcel locker or pickup station', 'ready_for_pickup'],
      ['2026-05-04T10:00:00.000Z', 'Out for delivery', 'out_for_delivery'],
      ['2026-05-03T10:00:00.000Z', 'Unloaded at a sorting centre', 'in_transit'],
      ['2026-05-02T10:00:00.000Z', 'Loaded for transport', 'in_transit'],
      ['2026-05-01T10:00:00.000Z', 'Picked up', 'accepted'],
    ]);
  });

  it.each(['chinese', 'english'] as const)('reads the delivery-side scans after a return scan as the trip back (%s)', (language) => {
    const returned = history(language, [0, 1, 6, 3, 4, 5]);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Returned to the sender' });
    expect(returned.events?.slice(0, 4).map((event) => [event.description, event.stage])).toEqual([
      ['Returned to the sender', 'returned'],
      ['In a parcel locker or station on its way back', 'exception'],
      ['Out for delivery back to the sender', 'exception'],
      ['Return to the sender started', 'exception'],
    ]);
  });

  it.each(['chinese', 'english'] as const)('keeps return transit open before sender delivery (%s)', language => {
    expect(history(language, [0, 1, 6])).toMatchObject({ status: 'exception', current_stage: 'exception' });
    for (const rows of [[0, 1, 6, 3], [0, 1, 6, 3, 4]]) {
      expect(history(language, rows)).toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ provider_leg: 'return' }, ...rows.slice(1).map(() => ({}))] });
    }
  });

  it('leaves labels of other carriers and unknown YTO labels to the shared rules', () => {
    const other = parseParcelsAppResponse({ carriers: ['Example Parcel Co'], states: [{ date: '2026-05-01T18:00:00Z', status: '派件扫描', carrier: 0 }] }, number, identity());
    expect(other.events?.[0]).toMatchObject({ description: '派件扫描', stage: 'pending', stage_source: 'none' });
    const unknown = parseParcelsAppResponse({ carriers: ['YTO Express'], states: [{ date: '2026-05-01T18:00:00Z', status: '问题件扫描', carrier: 0 }] }, number, identity());
    expect(unknown.events?.[0]).toMatchObject({ description: '问题件扫描', stage: 'pending', stage_source: 'none' });
  });

  it("reads CDEK's relayed leg labels by CDEK's vocabulary and keeps their wording", () => {
    const labels = ['Принят в городе отправителя', 'Отправлен в город получателя', 'В транзитном городе', 'Принят в городе получателя', 'На доставке у курьера', 'Вручено'];
    const states = (count: number) => labels.slice(0, count).map((status, index) => ({ date: `2026-05-01T07:00:0${index}Z`, status, carrier: 0 })).reverse();
    const delivered = parseParcelsAppResponse({ carriers: ['CDEK'], states: states(6) }, number, identity());
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Вручено' });
    expect(delivered.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Вручено', 'delivered', 'carrier_map'],
      ['На доставке у курьера', 'out_for_delivery', 'carrier_map'],
      ['Принят в городе получателя', 'in_transit', 'carrier_map'],
      ['В транзитном городе', 'in_transit', 'carrier_map'],
      ['Отправлен в город получателя', 'in_transit', 'carrier_map'],
      ['Принят в городе отправителя', 'accepted', 'carrier_map'],
    ]);
    expect(parseParcelsAppResponse({ carriers: ['CDEK'], states: states(1) }, number, identity())).toMatchObject({ current_stage: 'accepted' });
  });

  it("reads Morocco Post's relays of the sending post by Barid Al-Maghrib's map, on their day alone", () => {
    // Shape of ParcelsApp's copies of Barid Al-Maghrib's tracker on an item from Australia: its English for the
    // page's wordings, and the sending post's digits on a twelve-hour dial (22:21 written 10:21). Australia
    // Post's own row has its digits too, 22:21:11 in New South Wales.
    const parsed = parseParcelsAppResponse({ carriers: ['Australia Post', 'Morocco Post'], states: [
      { date: '2026-11-03T22:21:11Z', status: 'Cleared and awaiting international departure', location: 'EXAMPLE NSW', carrier: 0 },
      { date: '2026-11-03T10:21:00Z', status: 'Package shipped', location: 'Example, Australia', carrier: 1 },
      { date: '2026-10-28T02:37:00Z', status: 'Shipment received for export', location: 'Example, Australia', carrier: 1 },
      { date: '2026-10-27T09:18:00Z', status: 'Shipment picked up', location: 'Example, Australia', carrier: 1 },
    ] }, number, identity());
    // The relay at the minute of the sending post's own scan is that scan's copy.
    expect(parsed.events?.map((event) => [event.description, event.stage, event.stage_source, event.time, event.local_time, event.time_zone]))
      .toEqual([
        ['Cleared and awaiting international departure', 'in_transit', expect.any(String), '2026-11-03T11:21:11.000Z', undefined, 'Australia/Sydney'],
        ['Shipment received for export', 'in_transit', 'carrier_map', undefined, '2026-10-28', undefined],
        ['Shipment picked up', 'accepted', 'carrier_map', undefined, '2026-10-27', undefined],
      ]);
    // Without the sending post's scan it keeps its day.
    expect(parseParcelsAppResponse({ carriers: ['Morocco Post'], states: [
      { date: '2026-11-03T10:21:00Z', status: 'Package shipped', location: 'Example, Australia', carrier: 0 },
    ] }, number, identity()).events?.map((event) => [event.description, event.local_time])).toEqual([['Package shipped', '2026-11-03']]);
    // A relay at the scan's minute but at another hour on the dial, or on another day, is a scan of its own.
    expect(parseParcelsAppResponse({ carriers: ['Australia Post', 'Morocco Post'], states: [
      { date: '2026-11-04T10:21:00Z', status: 'Package shipped', location: 'Example, Australia', carrier: 1 },
      { date: '2026-11-03T22:21:11Z', status: 'Cleared and awaiting international departure', location: 'EXAMPLE NSW', carrier: 0 },
      { date: '2026-11-03T03:21:00Z', status: 'Shipment received for export', location: 'Example, Australia', carrier: 1 },
    ] }, number, identity()).events?.map((event) => [event.description, event.time ?? event.local_time])).toEqual([
      ['Package shipped', '2026-11-04'],
      ['Cleared and awaiting international departure', '2026-11-03T11:21:11.000Z'],
      ['Shipment received for export', '2026-11-03'],
    ]);
    // A sending post read as an instant is compared on its home clock: bpost's 13:05 UTC is 14:05 in Brussels, 2:05 on the dial.
    const fromBelgium = (relayDate: string) => parseParcelsAppResponse({ carriers: ['bpost', 'Morocco Post'], destinationCode: 'MA', states: [
      { date: relayDate, status: 'Package shipped', location: 'Example, Belgium', carrier: 1 },
      { date: '2026-11-03T13:05:00Z', status: 'Item dispatched abroad', location: 'EXAMPLE', carrier: 0 },
    ] }, number, identity()).events?.map((event) => [event.description, event.time ?? event.local_time]);
    expect(fromBelgium('2026-11-03T02:05:00Z')).toEqual([['Item dispatched abroad', '2026-11-03T13:05:00.000Z']]);
    // Its UTC hour on the dial is not its copy.
    expect(fromBelgium('2026-11-03T01:05:00Z')).toHaveLength(2);
    // Synthetic rows: Morocco Post's own dispatch in Rabat, or a row with no place, at the dial's minute of a scan of the same
    // stage in New South Wales, is a scan of its own: the relays name the sending post's country.
    for (const location of ['Rabat, Morocco', '']) {
      expect(parseParcelsAppResponse({ carriers: ['Australia Post', 'Morocco Post'], states: [
        { date: '2026-11-03T22:21:11Z', status: 'Cleared and awaiting international departure', location: 'EXAMPLE NSW', carrier: 0 },
        { date: '2026-11-03T10:21:00Z', status: 'Package shipped', location, carrier: 1 },
      ] }, number, identity()).events?.map((event) => event.description), location)
        .toEqual(['Cleared and awaiting international departure', 'Package shipped']);
    }
  });

  it("reads DPEX's relayed scans as the event numbers they are written with, its booking as a registration", () => {
    // Shape of ParcelsApp's copy of DPEX's tracker on a parcel no rule names, the last mile another carrier's.
    const parsed = parseParcelsAppResponse({ carriers: ['DPEX', 'Example Courier'], states: [
      { date: '2026-11-27T05:17:00Z', status: 'Picked up by courier', carrier: 1 },
      { date: '2026-11-16T05:32:00Z', status: 'Sorted to Destination', location: 'Example Hub', carrier: 0 },
      { date: '2026-11-14T01:42:00Z', status: 'Arrived Hub', location: 'Example Hub', carrier: 0 },
      { date: '2026-11-13T22:14:00Z', status: 'Collection', location: 'Example Hub', carrier: 0 },
      { date: '2026-11-11T01:16:00Z', status: 'Documentation Prepared', location: 'Example Hub', carrier: 0 },
      { date: '2026-11-11T01:16:00Z', status: 'Shipment Finalised', location: 'Example Hub', carrier: 0 },
    ] }, number, identity());
    expect(parsed.events?.slice(2).map((event) => [event.description, event.stage])).toEqual([
      ['Arrived Hub', 'in_transit'], ['Collection', 'accepted'], ['Documentation Prepared', 'registered'], ['Shipment Finalised', 'registered'],
    ]);
    // Another carrier's "Collection" is not DPEX's.
    expect(parseParcelsAppResponse({ carriers: ['Example Parcel Co'], states: [{ date: '2026-11-13T22:14:00Z', status: 'Collection', carrier: 0 }] },
      number, identity()).events?.[0]?.stage).not.toBe('accepted');
  });

  it("reads GFS Express's relayed scans by its own map, beside Cainiao's", () => {
    // Shape of ParcelsApp's copy of an AliExpress parcel GFS carries: Cainiao's scans, then GFS's own.
    const parsed = parseParcelsAppResponse({ carriers: ['Cainiao', 'GFS Express'], states: [
      { date: '2026-12-05T08:59:00Z', status: 'Departed from parcel origin port', carrier: 1 },
      // GFS's estimates of the flight, which its own answer leaves out.
      { date: '2026-12-05T01:13:18Z', status: 'Estimated time of arrival at destination port', carrier: 1 },
      { date: '2026-12-05T01:13:18Z', status: 'Estimated time of depart from original port', carrier: 1 },
      { date: '2026-12-02T17:31:20Z', status: 'Parcel sent', carrier: 1 },
      { date: '2026-12-02T20:31:20Z', status: 'Arrived at departure transport hub', carrier: 0 },
      { date: '2026-12-02T04:33:05Z', status: 'Parcel received and inbound', carrier: 1 },
      { date: '2026-11-30T07:21:03Z', status: 'Accepted by carrier', carrier: 0 },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Departed from parcel origin port', 'in_transit'], ['Parcel sent', 'in_transit'], ['Arrived at departure transport hub', 'in_transit'],
      ['Parcel received and inbound', 'in_transit'], ['Accepted by carrier', 'accepted'],
    ]);
    // Another carrier's "Parcel sent" is not GFS's.
    expect(parseParcelsAppResponse({ carriers: ['Example Parcel Co'], states: [{ date: '2026-12-02T17:31:20Z', status: 'Parcel sent', carrier: 0 }] },
      number, identity()).events?.[0]?.stage).not.toBe('in_transit');
  });

  it("reads DPEX's rows as instants, at the minutes of the delivering courier's own scans", () => {
    // Shape of ParcelsApp's copy of a parcel DPEX hands to Post Haste in New Zealand: DPEX's rows under the UTC label
    // are instants, and Post Haste's are Auckland's wall clock.
    const parsed = parseParcelsAppResponse({ carriers: ['DPEX', 'Post Haste'], destination: 'New Zealand', states: [
      { date: '2026-11-30T13:50:00Z', status: 'Delivery. Delivered in area Example by Courier', carrier: 1 },
      { date: '2026-11-30T00:51:00Z', status: 'Delivered', location: 'Example, New Zealand', carrier: 0 },
      { date: '2026-11-29T22:51:00Z', status: 'Out for Delivery', location: 'Example, New Zealand', carrier: 0 },
      { date: '2026-11-14T06:14:00Z', status: 'Collection', location: 'Singapore, Singapore', carrier: 0 },
    ] }, number, identity());
    const instant = (time: unknown) => (typeof time === 'string' ? new Date(time).toISOString() : time);
    expect(parsed.events?.map((event) => [event.description, instant(event.time)])).toEqual([
      ['Delivered', '2026-11-30T00:51:00.000Z'],
      ['Delivery. Delivered in area Example by Courier', '2026-11-30T00:50:00.000Z'],
      ['Out for Delivery', '2026-11-29T22:51:00.000Z'],
      ['Collection', '2026-11-14T06:14:00.000Z'],
    ]);
  });

  it("reads Veho's rows as instants, wherever its facility", () => {
    // Shape of ParcelsApp's copy of a Veho parcel back at its California facility: the row comes at the second of
    // Veho's own instant for it, so New York's clock, the catalog's, would put it five hours late.
    const parsed = parseParcelsAppResponse({ carriers: ['Veho'], destination: 'United States', states: [
      { date: '2026-12-19T17:39:00Z', status: 'Issue with order', location: 'Sample Valley, CA', carrier: 0 },
      { date: '2026-12-18T13:04:45Z', status: 'Arrived at Veho facility', location: 'Sample Valley, CA', carrier: 0 },
    ] }, number, identity());
    const instant = (time: unknown) => (typeof time === 'string' ? new Date(time).toISOString() : time);
    expect(parsed.events?.map((event) => [event.description, instant(event.time)])).toEqual([
      ['Issue with order', '2026-12-19T17:39:00.000Z'],
      ['Arrived at Veho facility', '2026-12-18T13:04:45.000Z'],
    ]);
  });

  it("reads SupCourier's rows as instants, as WANBExpress's rows of the same scans show", () => {
    // Shape of ParcelsApp's copy of a SupCourier parcel WANBExpress carries: the same scan under both names, WANBExpress's
    // on China's clock. On New York's clock, the catalog's, SupCourier's would come five hours after it.
    const parsed = parseParcelsAppResponse({ carriers: ['SupCourier', 'WANBExpress'], destination: 'Germany', states: [
      { date: '2026-12-11T10:20:30Z', status: 'Parcel Data Received', location: '', carrier: 1 },
      { date: '2026-12-11T02:20:30Z', status: 'Shipment information received', location: '', carrier: 0 },
    ] }, number, identity());
    const instants = (parsed.events ?? []).map(({ time }) => typeof time === 'string' ? new Date(time).toISOString() : time);
    expect(new Set(instants)).toEqual(new Set(['2026-12-11T02:20:30.000Z']));
  });

  it("reads Fanzhirun International's rows as instants, as the delivering network's own label shows", () => {
    const parsed = parseParcelsAppResponse({ carriers: ['FZR'], destination: 'United States', states: [
      { date: '2026-04-07T07:30:33Z', status: 'Shipping Label Created', location: '', carrier: 0 },
      { date: '2026-04-07T06:55:57Z', status: 'Shipment Arrived at Facility', location: 'EXAMPLE TOWN, CA', carrier: 0 },
    ] }, number, identity());
    expect((parsed.events ?? []).map(({ time }) => new Date(String(time)).toISOString()))
      .toEqual(['2026-04-07T07:30:33.000Z', '2026-04-07T06:55:57.000Z']);
  });

  it("reads Passport's UTC label as Passport's page does, and Parcel Right's digits as its wall clock", () => {
    // Shape of ParcelsApp's copy of a Passport parcel into Queensland: Passport's own steps and the Parcel Right scans it
    // converts carry Passport's UTC digits; Parcel Right's own rows carry its local clock under the same label.
    const parsed = parseParcelsAppResponse({ carriers: ['Passport Shipping', 'ParcelRight'], destination: 'Australia', states: [
      { date: '2026-12-18T08:20:43Z', status: 'Touchdown! Your parcel has landed.', location: 'BNE, AU', carrier: 1 },
      { date: '2026-12-18T06:27:00Z', status: 'All clear! Your parcel’s passed customs and is ready for the next leg.', location: 'Mansfield, Brisbane AU', carrier: 0 },
      { date: '2026-12-17T21:20:00Z', status: 'Touchdown! Your parcel has landed.', location: 'BNE AU', carrier: 0 },
      { date: '2026-12-14T14:07:40Z', status: 'We’ve received your delivery details. We’ll let you know as soon as your parcel is in our hands.', location: 'Example Town, US', carrier: 1 },
      { date: '2026-12-14T13:01:00Z', status: 'Shipped from origin processing center', location: 'Example City, NJ, US', carrier: 0 },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [(event.description ?? '').slice(0, 20), event.time ?? null, event.local_time ?? null])).toEqual([
      ['Touchdown! Your parc', null, '2026-12-18T08:20:43.000'],
      ['All clear! Your parc', '2026-12-18T06:27:00.000Z', null],
      ['Touchdown! Your parc', '2026-12-17T21:20:00.000Z', null],
      ['We’ve received your ', null, '2026-12-14T14:07:40.000'],
      ['Shipped from origin ', '2026-12-14T13:01:00.000Z', null],
    ]);
    // Without a partner Passport converts, its own steps keep the label and a relayed scan takes its place's clock.
    const relayed = parseParcelsAppResponse({ carriers: ['Passport Shipping', 'PostNL'], destination: 'Netherlands', states: [
      { date: '2026-12-18T09:15:00Z', status: 'Delivered', location: 'Amsterdam, NL', carrier: 0 },
      { date: '2026-12-14T13:01:00Z', status: 'Shipped from origin processing center', location: 'Example City, NJ, US', carrier: 0 },
    ] }, number, identity());
    expect(relayed.events?.map((event) => [event.description, event.time ?? null, event.local_time ?? null])).toEqual([
      ['Delivered', '2026-12-18T08:15:00.000Z', null],
      ['Shipped from origin processing center', '2026-12-14T13:01:00.000Z', null],
    ]);
  });

  it("reads a scan at a Correios unit on Correios's clock, whoever relays it", () => {
    const instant = (time: unknown) => (typeof time === 'string' ? new Date(time).toISOString() : time);
    // Shape of ParcelsApp's copy of a Deutsche Post parcel to Brazil: UPU's row at a Correios unit (BR, the state's letters,
    // the unit's number) has the digits of Correios's own row of that scan, on Brasília's clock. Read on Berlin's, the
    // parcel carrier's, it came four hours before Correios's.
    const toBrazil = parseParcelsAppResponse({ carriers: ['Deutsche Post - DHL Paket', 'Universal Postal Union'], destination: 'Brazil', states: [
      { date: '2026-12-19T11:24:00Z', status: 'Item out of sorting centre', location: 'BRPR100', carrier: 1 },
      { date: '2026-12-16T10:39:00Z', status: 'Departed from sorting center in destination country', location: 'CURITIBA, Brazil', carrier: 1 },
    ] }, number, identity());
    expect(toBrazil.events?.map((event) => [event.description, instant(event.time)])).toEqual([
      ['Item out of sorting centre', '2026-12-19T14:24:00.000Z'],
      ['Departed from sorting center in destination country', '2026-12-16T13:39:00.000Z'],
    ]);
    // India Post's copy of a posting in Brazil has UPU's digits for it: read on Kolkata's clock, it came eight and a half
    // hours before UPU's.
    const fromBrazil = parseParcelsAppResponse({ carriers: ['India Post', 'Universal Postal Union'], origin: 'Brazil', destination: 'India', states: [
      { date: '2026-11-19T10:20:00Z', status: 'Item Booked', location: 'BRSC100', carrier: 0 },
      { date: '2026-11-19T10:20:00Z', status: 'Posting/Collection', location: 'BRSC100', carrier: 1 },
    ] }, number, identity());
    expect(fromBrazil.events?.map((event) => [event.description, instant(event.time)])).toEqual([
      ['Item Booked', '2026-11-19T13:20:00.000Z'],
      ['Posting/Collection', '2026-11-19T13:20:00.000Z'],
    ]);
  });

  it("reads Swiss Post's office of exchange rows it relays under no carrier on Swiss Post's clock", () => {
    const instant = (time: unknown) => (typeof time === 'string' ? new Date(time).toISOString() : time);
    // Shape of ParcelsApp's copy of a Cainiao parcel to Switzerland: Swiss Post's rows at its office of exchange come
    // without a carrier, at the digits of Cainiao's own rows of the same receipt and sorting, which Cainiao states +01:00.
    const states = [
      { date: '2026-12-20T14:08:00Z', status: 'Item has left OE for domestic channels (OE)' },
      { date: '2026-12-20T13:38:00Z', status: 'Item received at OE (OE)' },
    ];
    const toSwitzerland = parseParcelsAppResponse({ carriers: ['Cainiao'], destination: 'Switzerland', states }, number, identity());
    expect(toSwitzerland.events?.map((event) => [event.description, instant(event.time)])).toEqual([
      ['Item has left OE for domestic channels (OE)', '2026-12-20T13:08:00.000Z'],
      ['Item received at OE (OE)', '2026-12-20T12:38:00.000Z'],
    ]);
    // Bound elsewhere, the same words name no Swiss office, and the rows keep their wall clocks.
    const elsewhere = parseParcelsAppResponse({ carriers: ['Cainiao'], destination: 'Germany', states }, number, identity());
    expect(elsewhere.events?.map((event) => [event.time ?? null, event.local_time])).toEqual([
      [null, '2026-12-20T14:08:00.000'], [null, '2026-12-20T13:38:00.000'],
    ]);
  });

  it("dates Cainiao's linehaul steps on the partner line's clock when the line gives the same scan at its instant", () => {
    // Shape of ParcelsApp's copy of a parcel GFS Express flies to Saudi Arabia: Cainiao's tracker states its arrival at the
    // departure hub and its flight out on GMT+3, and GFS's own scans of them come at those digits on Riyadh's clock.
    const states = [
      { date: '2026-12-06T00:18:00Z', status: 'Arrived at linehaul office', carrier: 0 },
      { date: '2026-12-05T21:18:00Z', status: 'Arrive at the port of destination', carrier: 1 },
      { date: '2026-12-05T14:59:00Z', status: 'Leaving from departure country/region', carrier: 0 },
      { date: '2026-12-05T11:59:00Z', status: 'Departed from parcel origin port', carrier: 1 },
      { date: '2026-12-02T23:31:20Z', status: 'Arrived at departure transport hub', carrier: 0 },
      { date: '2026-12-02T20:31:20Z', status: 'Parcel sent', carrier: 1 },
      { date: '2026-11-30T15:21:03Z', status: 'Accepted by carrier', carrier: 0 },
    ];
    const times = (rows: typeof states) => Object.fromEntries(parseParcelsAppResponse({ carriers: ['Cainiao', 'GFS Express'],
      destination: 'Saudi Arabia', states: rows }, number, identity()).events?.map((event) => [event.description, event.time]) ?? []);
    const instant = (time: unknown) => (typeof time === 'string' ? new Date(time).toISOString() : time);
    const read = times(states);
    expect(Object.fromEntries(Object.entries(read).map(([description, time]) => [description, instant(time)]))).toEqual({
      'Arrived at linehaul office': '2026-12-05T21:18:00.000Z', 'Arrive at the port of destination': '2026-12-05T21:18:00.000Z',
      'Leaving from departure country/region': '2026-12-05T11:59:00.000Z', 'Departed from parcel origin port': '2026-12-05T11:59:00.000Z',
      'Arrived at departure transport hub': '2026-12-02T20:31:20.000Z', 'Parcel sent': '2026-12-02T20:31:20.000Z',
      // Cainiao's sorting centres stay on China's clock.
      'Accepted by carrier': '2026-11-30T07:21:03.000Z',
    });
    // Without the line's scan at the digits, Cainiao's own linehaul stays on China's clock.
    const alone = times(states.filter((state) => state.carrier === 0));
    expect(instant(alone['Arrived at departure transport hub'])).toBe('2026-12-02T15:31:20.000Z');
    expect(instant(alone['Leaving from departure country/region'])).toBe('2026-12-05T06:59:00.000Z');
    // Nor do digits at a minute's first second, nor China's own eight hours, move it.
    const minute = times(states.map((state) => ({ ...state, date: state.date.replace(':31:20Z', ':31:00Z') })));
    expect(instant(minute['Arrived at departure transport hub'])).toBe('2026-12-02T15:31:00.000Z');
    const china = times(states.map((state) => (state.status === 'Parcel sent' ? { ...state, date: '2026-12-02T15:31:20Z' } : state)));
    expect(instant(china['Arrived at departure transport hub'])).toBe('2026-12-02T15:31:20.000Z');
  });

  it("reads BRT's relayed Italian labels by its own map, and DPD's Italian arrival at the delivery depot", () => {
    // Shape of ParcelsApp's copy of a DPD parcel BRT delivers in Italy: BRT's own Italian labels beside DPD Group's.
    const parsed = parseParcelsAppResponse({ carriers: ['BRT Bartolini', 'DPD Group'], states: [
      { date: '2026-10-22T12:26:00Z', status: 'CONSEGNATA', carrier: 0, location: 'EXAMPLE DEPOT (990)' },
      { date: '2026-10-22T08:37:51+00:00', status: 'Presso il centro di consegna', carrier: 1 },
      { date: '2026-10-22T08:37:00Z', status: 'ARRIVATA IN FILIALE', carrier: 0, location: 'EXAMPLE DEPOT (990)' },
      { date: '2026-10-22T00:00:00Z', status: 'IN CONSEGNA', carrier: 0, location: 'EXAMPLE DEPOT (990)' },
      { date: '2026-10-21T21:00:00Z', status: 'PARTITA', carrier: 0, location: 'EXAMPLE ORIGIN (991)' },
      { date: '2026-10-21T18:00:00Z', status: 'RITIRATA', carrier: 0, location: 'EXAMPLE ORIGIN (991)' },
      { date: '2026-10-19T13:07:00Z', status: 'DATI SPEDIZ. TRASMESSI A BRT', carrier: 0, location: 'EXAMPLE ORIGIN (991)' },
    ] }, number, identity());
    expect(Object.fromEntries(parsed.events?.map((event) => [event.description, event.stage]) ?? [])).toEqual({
      CONSEGNATA: 'delivered', 'Presso il centro di consegna': 'in_transit', 'ARRIVATA IN FILIALE': 'in_transit', 'IN CONSEGNA': 'out_for_delivery',
      PARTITA: 'in_transit', RITIRATA: 'accepted', 'DATI SPEDIZ. TRASMESSI A BRT': 'registered',
    });
    // BRT dates its round by the day alone, in Italian as in English.
    const round = parsed.events?.find((event) => event.description === 'IN CONSEGNA');
    expect([round?.time, round?.local_time]).toEqual([undefined, '2026-10-22']);
  });

  it("reads Croatia Post's relayed labels by its own map and a post abroad on that office's clock", () => {
    // Shape of ParcelsApp's copy of Hrvatska pošta's tracker: its wall clocks under a UTC label.
    const parcel = (rows: string[][]) => parseParcelsAppResponse({ carriers: ['Croatia Post'],
      states: rows.map(([date, status, location]) => ({ date, status, location, carrier: 0 })) }, number, identity());
    const parsed = parcel([
      ['2026-10-14T05:46:00Z', 'The shipment has been handed over to the parcelstation', ''],
      ['2026-10-12T11:25:00Z', 'Delivery attempt', ''],
      ['2026-10-10T20:47:00Z', 'Item received in destination country', 'GBEXAA EXAMPLE HUB'],
      ['2026-10-10T04:37:00Z', 'Item received', 'GBEXAA EXAMPLE HUB'],
      ['2026-10-09T03:08:00Z', 'Item sent', '10000 EXAMPLE CITY'],
      ['2026-10-06T10:23:00Z', 'Item received', '20000 EXAMPLE TOWN'],
    ]);
    expect(parsed).toMatchObject({ current_stage: 'ready_for_pickup' });
    // A scan without an office can be the destination post's, on its clock: its wall clock stays.
    expect(parsed.events?.map((event) => [event.description, event.stage, event.time ?? event.local_time])).toEqual([
      ['The shipment has been handed over to the parcelstation', 'ready_for_pickup', '2026-10-14T05:46:00.000'],
      ['Delivery attempt', 'failed_attempt', '2026-10-12T11:25:00.000'],
      ['Item received in destination country', 'in_transit', '2026-10-10T19:47:00.000Z'],
      ['Item received', 'in_transit', '2026-10-10T03:37:00.000Z'],
      ['Item sent', 'in_transit', '2026-10-09T01:08:00.000Z'],
      ['Item received', 'accepted', '2026-10-06T08:23:00.000Z'],
    ]);
    // An office abroad in a country of several zones names no clock.
    expect(parcel([['2026-10-10T04:37:00Z', 'Item received', 'USEXAA EXAMPLE HUB']]).events?.[0])
      .toMatchObject({ local_time: '2026-10-10T04:37:00.000' });
    // A delivery once the item is on its way back reaches its sender.
    expect(parcel([['2026-10-20T09:00:00Z', 'Item delivered', '20000 EXAMPLE TOWN'],
      ['2026-10-18T09:00:00Z', 'Item returned to sender', '20000 EXAMPLE TOWN']])).toMatchObject({ current_stage: 'returned' });
  });

  it("reads Chunghwa Post's relayed office and status as its own tracker does", () => {
    // ParcelsApp's copy puts the office before the status, and the tracker's follow-up column after it when empty.
    const parsed = parseParcelsAppResponse({ carriers: ['Chunghwa Post'], states: [
      { date: '2026-11-03T20:12:44Z', status: '範例航空郵件科, 已出口－資料詳如右方', carrier: 0, location: '' },
      { date: '2026-11-03T09:09:52Z', status: '範例中心國際快捷股, 到達出口互換局, 後續處理方式:', carrier: 0, location: '' },
      { date: '2026-11-02T15:26:30Z', status: '範例郵局, 交寄郵件', carrier: 0, location: '' },
      { date: '2026-11-02T09:25:14Z', status: 'Posted at post office', carrier: 0, location: 'Taiwan' },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.location, event.stage, event.stage_source, event.time])).toEqual([
      ['已出口－資料詳如右方', '範例航空郵件科', 'in_transit', 'carrier_map', '2026-11-03T12:12:44.000Z'],
      ['到達出口互換局', '範例中心國際快捷股', 'in_transit', 'carrier_map', '2026-11-03T01:09:52.000Z'],
      ['交寄郵件', '範例郵局', 'accepted', 'carrier_map', '2026-11-02T07:26:30.000Z'],
      ['Posted at post office', 'Taiwan', 'accepted', 'wording:language', '2026-11-02T01:25:14.000Z'],
    ]);
    // A follow-up with words in it can send the item elsewhere, so it is left unread.
    expect(parseParcelsAppResponse({ carriers: ['Chunghwa Post'], states: [
      { date: '2026-11-03T09:09:52Z', status: '範例中心國際快捷股, 到達出口互換局, 後續處理方式:退回', carrier: 0, location: '' },
    ] }, number, identity()).events?.[0]).toMatchObject({ description: '範例中心國際快捷股, 到達出口互換局, 後續處理方式:退回', stage: 'pending' });
  });

  it("reads China Post's scans a forwarder relays after their town and postcode as China Post's relayed wordings", () => {
    const rows: Array<[status: string, stage: string]> = [
      ['航空公司接收', 'in_transit'],
      ['示例市 100000, 已交承运商运输', 'in_transit'],
      ['示例市 100000, 邮件离开【示例市国际互换局】，正在发往下一站', 'in_transit'],
      ['示例市 100000, 【示例市国际互换局】已出口直封', 'in_transit'],
      ['示例市 100000, 送交出口海关', 'customs'],
      ['示例市 100000, 邮件已在【示例市国际公司营业部】完成分拣，准备发出', 'in_transit'],
      ['示例市 100000, 中国邮政已收取邮件', 'accepted'],
      // The forwarder platform's own row for the order's data, before the parcel.
      ['货物电子信息已经收到', 'registered'],
    ];
    const parsed = parseParcelsAppResponse({ carriers: ['Example Forwarder'], states: rows.map(([status], index) => ({
      date: `2026-11-0${9 - index}T10:00:00Z`, status, carrier: 0, location: '' })) }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.stage, event.stage_source]))
      .toEqual(rows.map(([status, stage]) => [status, stage, expect.stringMatching(/^wording:/)]));
    for (const [description, stage] of rows) {
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      // As a review keys the wording, its digits as "#".
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: description.replace(/\d+/g, '#') }), description)
        .toEqual({ kind: 'mapped', stage });
    }
    // A town without a postcode is no such place.
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: '示例市, 送交出口海关' }).kind).not.toBe('mapped');
  });

  it("reads Chunghwa Post's relayed delivery after a cancelled export as the item returned", () => {
    const states = (...rows: Array<[string, string]>) => rows.map(([date, status]) => ({ date, status, carrier: 0, location: '' }));
    const cancelled = parseParcelsAppResponse({ carriers: ['Chunghwa Post'], states: states(
      ['2026-11-06T08:25:14Z', '範例郵局, 投遞成功'],
      ['2026-11-06T07:12:52Z', '範例郵局, 到達寄達地投遞局'],
      ['2026-11-06T05:26:31Z', '範例中心國際快捷股, 出口國際郵件交寄註銷'],
      ['2026-11-03T09:09:52Z', '範例中心國際快捷股, 到達出口互換局'],
      ['2026-11-02T15:26:30Z', '範例郵局, 交寄郵件'],
    ) }, number, identity());
    // As the tracker's own answer reads them: the move after the cancellation is the return under way.
    expect(cancelled).toMatchObject({ current_stage: 'returned' });
    expect(cancelled.events?.map((event) => [event.stage, event.provider_leg, event.stage_source])).toEqual([
      ['returned', 'return', 'carrier_map'], ['exception', 'return', 'carrier_map'], ['exception', 'return', 'carrier_map'],
      ['in_transit', undefined, 'carrier_map'], ['accepted', undefined, 'carrier_map'],
    ]);
    expect(cancelled.events?.[0]?.description).toBe('投遞成功');
    // An export after the cancellation sends the item out again, so its delivery abroad is a delivery.
    expect(parseParcelsAppResponse({ carriers: ['Chunghwa Post'], states: states(
      ['2026-11-12T08:25:14Z', '範例郵局, 投遞成功'],
      ['2026-11-08T20:12:44Z', '範例航空郵件科, 已出口－資料詳如右方'],
      ['2026-11-06T05:26:31Z', '範例中心國際快捷股, 出口國際郵件交寄註銷'],
      ['2026-11-02T15:26:30Z', '範例郵局, 交寄郵件'],
    ) }, number, identity())).toMatchObject({ current_stage: 'delivered' });
  });

  it("keeps the stage before Cainiao's last-mile notice, which is no scan", () => {
    const parsed = parseParcelsAppResponse({ carriers: ['Cainiao'], states: [
      { date: '2026-10-26T09:27:01Z', status: 'Arrived at departure transport hub', carrier: 0 },
      { date: '2026-10-26T07:36:00Z', status: 'Last-mile delivery forecast', carrier: 0 },
      { date: '2026-10-26T07:35:22Z', status: 'Outbound in sorting center', carrier: 0, location: 'Example District' },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Arrived at departure transport hub', 'in_transit', 'wording:language'],
      ['Last-mile delivery forecast', 'in_transit', 'none'],
      ['Outbound in sorting center', 'in_transit', 'wording:language'],
    ]);
  });

  it("shows a Cainiao step without the carrier's note, as Cainiao's tracker does, and reads it with the note where the step alone says nothing", () => {
    const parsed = parseParcelsAppResponse({ carriers: ['Cainiao'], states: [
      { date: '2026-11-01T12:00:00Z', status: 'Tracking number changed, Carrier note: Package relabeled', carrier: 0 },
      { date: '2026-11-01T10:00:00Z', status: 'Carrier update, Carrier note: Departed from facility', carrier: 0 },
      { date: '2026-11-01T08:00:00Z', status: 'Arrived at linehaul office, Carrier note: Arrived at linehual office', carrier: 0 },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Tracking number changed', 'in_transit', 'wording:language'],
      ['Departed from facility', 'in_transit', 'wording:language'],
      ['Arrived at linehaul office', 'in_transit', 'wording:language'],
    ]);
  });

  it("keeps the stage of the scan before USPS's redelivery reminder and closed research case, which are no scans", () => {
    const parsed = parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-05T15:00:00Z', status: 'Package Research Case Closed, Example City, ZZ', carrier: 0 },
      { date: '2026-11-04T15:00:00Z', status: 'Reminder to Schedule Redelivery of your item', carrier: 0 },
      { date: '2026-11-03T15:00:00Z', status: 'Notice Left (No Authorized Recipient Available)', carrier: 0, location: 'EXAMPLE CITY, ZZ 00000' },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', 'none'], ['failed_attempt', 'wording:provider'],
    ]);
    expect(parsed).toMatchObject({ current_stage: 'failed_attempt' });
  });

  it("keeps the stage of the scan before its note of the local post's number, which is no scan", () => {
    const parsed = parseParcelsAppResponse({ carriers: ['Example Line'], states: [
      { date: '2026-11-03T10:30:00Z', status: 'CLOSE BAG', carrier: 0, location: 'Example City, ZZ, US' },
      { date: '2026-11-02T22:29:00Z', status: 'The local post tracking number for this parcel is EX000000000IL. You can use this to track your parcel through the tracking page of the local postal service.', carrier: 0 },
      { date: '2026-11-02T14:56:00Z', status: 'PROCESSED', carrier: 0, location: 'Example City, ZZ, US' },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'wording:language'], ['in_transit', 'none'], ['in_transit', 'wording:language'],
    ]);
  });

  it("keeps the missed delivery before DPD UK's daily delay notices, which are no scans", () => {
    const parsed = parseParcelsAppResponse({ carriers: ['DPD UK'], states: [
      { date: '2026-11-05T05:22:00Z', status: 'There has been a delay with your delivery', carrier: 0 },
      { date: '2026-11-04T05:31:00Z', status: 'There has been a delay with your delivery', carrier: 0 },
      { date: '2026-11-03T12:10:00Z', status: 'We were unable to deliver the parcel as there was a query with the address', carrier: 0 },
      { date: '2026-11-03T05:46:00Z', status: 'The parcel is on the vehicle for delivery', carrier: 0 },
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', 'none'], ['failed_attempt', 'wording:provider'], ['out_for_delivery', 'wording:language'],
    ]);
    expect(parsed).toMatchObject({ current_stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: 'There has been a delay with your delivery' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
  });

  it("reads Mayi Yinfu's relayed airport hand-over as transit, and its delivery abroad as a delivery", () => {
    const parcel = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['DHL Parcel Spain', 'Mayiyinfu'],
      originCode: 'CN', destinationCode: 'ES', states }, number, identity());
    const handOver = parcel([
      { date: '2026-10-03T19:41:20Z', status: 'Delivered', carrier: 1, location: 'China' },
      { date: '2026-10-03T12:50:07Z', status: '已排航班', carrier: 1, location: 'SZ' },
    ]);
    expect(handOver).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(handOver.events?.[0]).toMatchObject({ description: 'The goods have been delivered to the airport', stage: 'in_transit', stage_source: 'carrier_map' });
    // The flight booked for the parcel is still to come: no scan.
    expect(handOver.events).toHaveLength(1);
    // The delivery the forwarder copies, and another carrier's bare "Delivered", stay deliveries.
    for (const state of [{ status: 'The shipment has been successfully delivered', carrier: 1, location: 'ES' },
      { status: 'Delivered', carrier: 1, location: 'Example City, Spain' }, { status: 'Delivered', carrier: 0, location: 'China' }]) {
      expect(parcel([{ date: '2026-10-16T15:10:00Z', ...state }])).toMatchObject({ status: 'delivered' });
    }
  });

  it('reads a delivery placed at a customs cargo station as the hand-over out of customs, and one at a door as a delivery', () => {
    const parcel = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['YTO Express'],
      originCode: 'CN', destinationCode: 'JP', states }, number, identity());
    const cleared = parcel([
      { date: '2026-11-18T09:20:00Z', status: 'Shipment received for sorting', carrier: 0, location: 'Example Center, Japan' },
      { date: '2026-11-18T05:41:30Z', status: 'Delivered to your doorstep', carrier: 0, location: 'Example Customs Cargo Station, Japan' },
      { date: '2026-11-18T05:36:10Z', status: 'Move out', carrier: 0, location: 'Example Customs Cargo Station, Japan' },
      { date: '2026-11-18T05:30:00Z', status: 'Customs cleared', carrier: 0, location: 'Example Customs Cargo Station, Japan' },
    ]);
    expect(cleared).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(cleared.events?.[1]).toMatchObject({ description: 'Delivered to your doorstep', stage: 'in_transit', stage_source: 'carrier_map' });
    for (const location of ['Example Town, Japan', undefined]) {
      expect(parcel([{ date: '2026-11-19T05:41:30Z', status: 'Delivered to your doorstep', carrier: 0, ...(location ? { location } : {}) }]))
        .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    }
  });

  it("reads the placed scans of YTO's line to Japan as the instants they are, and a domestic waybill's on China's clock", () => {
    const times = (states: Record<string, unknown>[], destinationCode: string) => parseParcelsAppResponse({ carriers: ['YTO Express'],
      originCode: 'CN', destinationCode, states }, number, identity()).events?.map((scan) => [scan.time, scan.time_zone]);
    const line = [
      { date: '2026-11-19T06:25:10Z', status: 'Delivered', carrier: 0, location: 'Example Center, Japan' },
      { date: '2026-11-19T00:50:00Z', status: 'On the way to be delivered', carrier: 0, location: 'Example Center, Japan' },
      { date: '2026-11-17T04:40:20Z', status: 'Collected', carrier: 0, location: "Example Warehouse, People's Republic of China" },
    ];
    expect(times(line, 'JP')?.map(([time]) => time)).toEqual(['2026-11-19T06:25:10.000Z', '2026-11-19T00:50:00.000Z', '2026-11-17T04:40:20.000Z']);
    expect(parseParcelsAppResponse({ carriers: ['YTO Express'], originCode: 'CN', destinationCode: 'JP', states: line.slice(1) }, number, identity()))
      .toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Out for delivery' });
    expect(times([{ date: '2026-11-17T04:40:20Z', status: 'Collected', carrier: 0 }], 'JP')).toEqual([['2026-11-16T20:40:20.000Z', 'Asia/Shanghai']]);
    expect(times(line.slice(2), 'CN')).toEqual([['2026-11-16T20:40:20.000Z', 'Asia/Shanghai']]);
  });

  it("reads ZTO International's lines on a parcel to Hong Kong by the steps its tracker files them under, in ParcelsApp's English", () => {
    const states = [
      { date: '2026-11-21T12:30:00Z', status: 'Self-pickup shelf', carrier: 0 },
      { date: '2026-11-21T10:15:00Z', status: 'Out for delivery', carrier: 0 },
      { date: '2026-11-21T05:00:00Z', status: 'Arrived at distribution center', carrier: 0 },
      { date: '2026-11-21T03:00:00Z', status: 'The package has been shipped', carrier: 0 },
      { date: '2026-11-21T01:30:00Z', status: 'Your package has been received', carrier: 0 },
      { date: '2026-11-20T17:00:00Z', status: 'Arrival', carrier: 0 },
      { date: '2026-11-20T11:00:00Z', status: 'Pre-order notification', carrier: 0 },
    ];
    const result = parseParcelsAppResponse({ carriers: ['ZTO International'], states }, number, identity());
    // The parcel waits on a pickup point's shelf, two hours after the round: ZTO International's own tracker words it 自提上架.
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', discovered_carrier: 'zto-international' });
    expect(result.events?.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['Self-pickup shelf', 'ready_for_pickup', 'carrier_map'],
      ['Out for delivery', 'out_for_delivery', expect.any(String)],
      ['Arrived at distribution center', 'in_transit', expect.any(String)],
      ['The package has been shipped', 'in_transit', 'carrier_map'],
      ['Your package has been received', 'accepted', 'carrier_map'],
      ['Arrival', 'in_transit', expect.any(String)],
      ['Pre-order notification', 'registered', 'carrier_map'],
    ]);
    // ZTO International dates its scans on Shanghai's clock.
    expect(result.events?.[0]).toMatchObject({ time: '2026-11-21T04:30:00.000Z', time_zone: 'Asia/Shanghai' });
    // The rendered page names the carrier under each line; another carrier's same words take no stage from ZTO's.
    const page = parseParcelsAppHtml(rendered(carrierRow('21 Nov 2026', '12:30', 'Self-pickup shelf', 'ZTO International')), number, null);
    expect(page.events?.[0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'carrier_map' });
    const other = parseParcelsAppResponse({ carriers: ['Example Express'], states: states.slice(0, 1) }, number, identity());
    expect(other.events?.[0]?.stage_source).not.toBe('carrier_map');
  });

  it("drops the flight a forwarder books on a GOFO parcel's Chinese leg, which is still to come", () => {
    const result = parseParcelsAppResponse({ carriers: ['GOFO'], originCode: 'CN', destinationCode: 'US', states: [
      { date: '2026-11-04T10:16:00Z', status: 'The flight has departed / Package in transit to destination country', carrier: 0 },
      { date: '2026-11-03T02:49:00Z', status: '预计11.4航班/Scheduled flight on November 4st', carrier: 0 },
      { date: '2026-10-31T14:53:25Z', status: 'Arriving at the airport - arranging flights', carrier: 0 },
    ] }, number, identity());
    expect(result.events?.map((event) => event.description)).toEqual([
      'The flight has departed / Package in transit to destination country', 'Arriving at the airport - arranging flights']);
  });

  it('reads the same scans from the rendered page', () => {
    const scan = (day: string, description: string) =>
      `<li class="event"><div class="event-time"><strong>0${day} May 2026</strong><span>18:00</span></div><div class="event-content"><strong>${description}</strong><span class="carrier">YTO Express</span></div></li>`;
    const page = rendered([scan('2', 'PDA正常签收扫描'), scan('1', '揽收扫描')].join(''));
    expect(parseParcelsAppHtml(page, number).events?.map((event) => [event.time, event.description, event.stage])).toEqual([
      ['2026-05-02T10:00:00.000Z', 'Delivered', 'delivered'],
      ['2026-05-01T10:00:00.000Z', 'Picked up', 'accepted'],
    ]);
  });
});

describe('ParcelsApp result parsing', () => {
  it('does not treat postal-code prompts or delivery preferences as movement', () => {
    const result = parseParcelsAppResponse(announced, number, identity());
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', tracking_provider: 'ParcelsApp' });
    expect(result.events).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    // An address in place of the destination names no country.
    expect(result.destination_country).toBeUndefined();
    expect(() => parseParcelsAppResponse({ states: [{ date: '2026-08-18T00:00:00Z', status: 'Enter the recipient postal code', require_fields: [{}] }] }, number, identity())).toThrow();
    // A prompt to track the parcel on a partner's site, a drop-off place, PaketShop or DHL receiving option the recipient booked or their details updated is no scan either.
    const prompted = parseParcelsAppResponse({ states: [{ date: '2026-08-19T00:00:00Z', status: 'Track Sendcloud shipment by tapping the button' },
      { date: '2026-08-18T12:00:00Z', status: 'A preferred drop-off location was booked for the shipment' },
      { date: '2026-08-18T11:50:00Z', status: 'A preferred location was designated as a reception option for this shipment.' },
      { date: '2026-08-18T11:40:00Z', status: 'Für diese Sendung wurde ein Liefertag als Empfangsoption vorgemerkt.' },
      { date: '2026-08-18T11:35:00Z', status: 'The preferred day delivery on 21.08.2026 was ordered by Recipient..' },
      { date: '2026-08-18T11:30:00Z', status: 'A desired PaketShop has been booked for the shipment' },
      { date: '2026-08-18T11:00:00Z', status: 'Recipient information updated' }, ...announced.states] }, number, identity());
    expect(prompted.events?.map(({ description }) => description)).toEqual(result.events?.map(({ description }) => description));
    // ParcelsApp's own check of the number comes as a state dated at the lookup: no scan, so no history.
    expect(() => parseParcelsAppResponse({ states: [{ date: '2026-08-19T00:00:00Z',
      status: 'Tracking number must contain only capital letters and digits. Please check that tracking number is correct.' }] }, number, identity()))
      .toThrow('No usable tracking events');
  });

  it.each(['json', 'html'])('classifies French preparation and a Mondial Relay hub scan separately (%s)', (transport) => {
    // Synthetic identifier, dates and depot; preserve only the wording that caused the bug.
    const states = [
      { date: '2026-01-05T08:30:00Z', status: 'Prise en charge de votre colis sur notre site logistique de VILLE-EXEMPLE.' },
      { date: '2026-01-04T09:15:00Z', status: "Colis en préparation chez l'expéditeur" },
    ];
    const parsed = transport === 'json' ? parseParcelsAppResponse({ states }, number, identity(), 'Europe/Paris')
      : parseParcelsAppHtml(rendered(row('05 Jan 2026', '08:30', states[0]!.status) + row('04 Jan 2026', '09:15', states[1]!.status)), number,
        'Europe/Paris');
    // Every logistics site logs its own "prise en charge": movement, not acceptance.
    expect(parsed).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_update: '2026-01-05T07:30:00.000Z', tracking_provider: 'ParcelsApp' });
    expect(parsed.events?.map(({ stage }) => stage)).toEqual(['in_transit', 'registered']);
    const preparationOnly = parseParcelsAppResponse({ states: [states[1]] }, number, identity());
    expect(preparationOnly).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it.each(['json', 'html'])('reads the TIPSA labels it relays twice over (%s)', (transport) => {
    // TIPSA's wording, written twice as ParcelsApp relays it; synthetic dates and agency.
    const scans = [
      ['08', '18:50', 'ENTREGADO'],
      ['07', '08:30', 'REPARTO'],
      ['06', '15:00', 'Ausente'],
      ['06', '08:30', 'REPARTO'],
      ['05', '17:20', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01'],
      ['05', '17:10', 'LEIDO EN DESTINO'],
      ['02', '22:20', 'TRANSITO'],
      ['02', '17:50', 'PENDIENTE DE ENTREGAR A TIPSA'],
    ] as const;
    const parsed = transport === 'json'
      ? parseParcelsAppResponse({ carriers: ['TIPSA'], states: scans.map(([day, time, label]) => ({
        date: `2026-05-${day}T${time}:00Z`, status: label + label, carrier: 0,
      })) }, number, identity())
      : parseParcelsAppHtml(rendered(scans.map(([day, time, label]) => carrierRow(`${day} May 2026`, time, label + label, 'TIPSA')).join('')), number);
    expect(parsed).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'ENTREGADO' });
    // TIPSA's history is on Madrid time, Portuguese agencies included.
    expect(parsed.events?.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-05-08T16:50:00.000Z', 'ENTREGADO', 'delivered'],
      ['2026-05-07T06:30:00.000Z', 'REPARTO', 'out_for_delivery'],
      ['2026-05-06T13:00:00.000Z', 'Ausente', 'failed_attempt'],
      ['2026-05-06T06:30:00.000Z', 'REPARTO', 'out_for_delivery'],
      ['2026-05-05T15:20:00.000Z', 'LECTURA EN AGENCIA DESTINO EJEMPLO 01', 'in_transit'],
      ['2026-05-05T15:10:00.000Z', 'LEIDO EN DESTINO', 'in_transit'],
      ['2026-05-02T20:20:00.000Z', 'TRANSITO', 'in_transit'],
      ['2026-05-02T15:50:00.000Z', 'PENDIENTE DE ENTREGAR A TIPSA', 'registered'],
    ]);
  });

  it('reads a Chinese row it relays with itself in brackets once', () => {
    // China Post's rows on a line's parcel, as ParcelsApp relays them without a translation; synthetic dates and office.
    const parsed = parseParcelsAppResponse({ states: [
      { date: '2026-05-03T10:00:00Z', status: '飞机进港(飞机进港)' },
      { date: '2026-05-02T10:00:00Z', status: '【示例市国际互换局】已出口直封(【示例市国际互换局】已出口直封)' },
      { date: '2026-05-01T10:00:00Z', status: '送交出口海关（送交出口海关）' },
    ] }, number, identity());
    expect(parsed.events?.map(({ description, stage }) => [description, stage])).toEqual([
      ['飞机进港', 'in_transit'], ['【示例市国际互换局】已出口直封', 'in_transit'], ['送交出口海关', 'customs']]);
    // A label with other words in its brackets keeps them.
    expect(parseParcelsAppResponse({ states: [{ date: '2026-05-01T10:00:00Z', status: '配達完了(Delivered)' }] }, number, identity())
      .events?.[0]?.description).toBe('配達完了(Delivered)');
    // An English row echoed in other capitals keeps its first copy.
    expect(parseParcelsAppResponse({ states: [{ date: '2026-05-01T10:00:00Z', status: 'Released by Customs(Released by customs)' }] }, number,
      identity()).events?.[0]?.description).toBe('Released by Customs');
  });

  it('keeps the Spanish of CTT Express\'s transit, relayed in Spanish and French at once', () => {
    const parsed = parseParcelsAppResponse({ states: [
      { date: '2026-05-01T10:00:00Z', status: 'EN TRANSITO = EN TRANSIT', location: 'C.O. SAMPLEVILLE A00' },
    ] }, number, identity());
    expect(parsed.events?.map(({ description, stage }) => [description, stage])).toEqual([['EN TRANSITO', 'in_transit']]);
  });

  it('collapses only a label made of two identical halves', () => {
    const parsed = parseParcelsAppResponse({ states: [
      { date: '2026-05-02T10:00:00Z', status: 'ENTREGADOENTREGADA' },
      { date: '2026-05-01T10:00:00Z', status: 'REPARTO REPARTO' },
    ] }, number, identity());
    expect(parsed.events?.map(({ description }) => description)).toEqual(['ENTREGADOENTREGADA', 'REPARTO REPARTO']);
  });

  it('binds a numberless response to its rendered result', () => {
    for (const html of [identity('OTHER123'), `<input value="${number}">`, identity() + identity()]) {
      expect(() => parseParcelsAppResponse(announced, number, html)).toThrow('identity missing');
    }
  });

  it('rejects malformed timestamps and error-only responses', () => {
    // Unlike a missing date, a malformed one fails the reply, even beside dated scans.
    for (const date of ['today', '2026-02-31T03:04:00', '2026-02-31T03:04:00Z']) {
      const states = [{ date, status: 'Delivered' }, { date: '2026-08-17T03:04:00Z', status: 'In transit' }];
      expect(() => parseParcelsAppResponse({ states }, number, identity())).toThrow();
    }
    expect(() => parseParcelsAppResponse({ error: 'NO_TRACKER', states: [] }, number, identity())).toThrow();
  });

  it('counts a state without a date instead of failing the reply or reading it as the latest scan', () => {
    // Live shape (2026-09-29): an Asendia Spain leg with no date after dated US scans.
    const undated = undatedLeg.states.find((state) => !('date' in state))!;
    const dated = undatedLeg.states.filter((state) => state !== undated);
    for (const states of [undatedLeg.states, [{ ...undated, date: null, status: 'Delivered' }, ...dated]]) {
      const parsed = parseParcelsAppResponse({ ...undatedLeg, states }, number, identity());
      expect(parsed).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Dispatched by Asendia',
        last_update: '2026-03-10T18:10:00.000Z', undated_event_count: 1 });
      // WNDirect, Asendia UK's former name, gives no location: its scan takes London's clock, UTC in March.
      expect(parsed.events?.map((scan) => scan.time ?? scan.local_time)).toEqual(dated.map((state) => DateTime.fromISO(String(state.date)).toUTC().toISO()));
    }
    expect(() => parseParcelsAppResponse({ ...undatedLeg, states: [undated] }, number, identity())).toThrow('No usable tracking events');
  });

  it('counts an offset-less date that no zone resolves, and places one that a zone resolves', () => {
    const states = [
      { date: '2026-03-11T09:00:00', status: 'Out for delivery', carrier: 0 },
      { date: '2026-03-10T18:10:00Z', status: 'Departed from the sorting centre', carrier: 0 },
    ];
    // A later wall time with no zone is no instant, so it cannot become the newest scan.
    expect(parseParcelsAppResponse({ carriers: ['bpost'], states }, number, identity())).toMatchObject({ current_stage: 'in_transit',
      last_update: '2026-03-10T18:10:00.000Z', undated_event_count: 1, events: [{ description: 'Departed from the sorting centre' }] });
    const placed = parseParcelsAppResponse({ carriers: ['bpost'], states }, number, identity(), 'Europe/Zurich');
    expect(placed).toMatchObject({ current_stage: 'out_for_delivery', last_update: '2026-03-11T08:00:00.000Z' });
    expect(placed.undated_event_count).toBeUndefined();
    // A scan that names no carrier keeps both wall clocks as local times, as scans (`unknownNetwork`).
    const nameless = parseParcelsAppResponse({ states: states.map(({ date, status }) => ({ date, status })) }, number, identity());
    expect(nameless).toMatchObject({ current_stage: 'out_for_delivery', last_update: null });
    expect(nameless.events?.map((scan) => [scan.time, scan.local_time])).toEqual([
      [undefined, '2026-03-11T09:00:00.000'], [undefined, '2026-03-10T18:10:00.000'],
    ]);
    expect(nameless.undated_event_count).toBeUndefined();
  });

  it('reads the undated state the page prints as "aN Inv NaN" as the JSON reply does', () => {
    // The page formats a missing date through Date.parse, so every field is NaN.
    const page = rendered(undatedLeg.states.map((state) => {
      const date = typeof state.date === 'string' ? DateTime.fromISO(state.date, { zone: 'UTC', locale: 'en' }) : null;
      return carrierRow(date?.toFormat('dd LLL yyyy') ?? 'aN Inv NaN', date?.toFormat('HH:mm') ?? 'aN:aN',
        String(state.status), undatedLeg.carriers[Number(state.carrier)]!);
    }).join(''));
    const html = parseParcelsAppHtml(page, number);
    const json = parseParcelsAppResponse(undatedLeg, number, identity());
    expect(html).toMatchObject({ undated_event_count: 1, last_update: json.last_update, current_stage: json.current_stage });
    // This page fixture has no location fields; its scan clocks and wording still agree.
    expect(html.events).toEqual(json.events?.map((event) => {
      const scan = { ...event };
      delete scan.location;
      return scan;
    }));
    expect(new Set(html.reported_carriers as string[])).toEqual(new Set(json.reported_carriers as string[]));
    expect(() => parseParcelsAppHtml(rendered(carrierRow('aN Inv NaN', 'aN:aN', 'Departed from Asendia', 'Asendia Spain')), number))
      .toThrow('No usable tracking events');
  });

  describe('a 1 January 00:00 placeholder', () => {
    const carriers = ['DPD Germany', 'Chronopost France'];
    const dated = [
      { date: '2026-09-24T14:05:00Z', status: 'Package delivered', carrier: 0 },
      { date: '2026-09-23T08:30:00Z', status: 'Colis en cours d\'acheminement', carrier: 1 },
      { date: '2026-09-22T19:10:00Z', status: 'Colis pris en charge', carrier: 1 },
    ];
    // The steps of DPD's progress bar, which ParcelsApp lists after the dated scans.
    const steps = (date: string) => ['Package info handed over to DPD', 'Package on the way', 'Package at the parcel delivery center',
      'Package out for delivery'].map((status) => ({ date, status, carrier: 0 }));
    const page = (states: { date: string; status: string; carrier: number }[]) => rendered(states.map(({ date, status, carrier }) => {
      const labeled = DateTime.fromISO(date, { zone: 'UTC', locale: 'en' });
      return carrierRow(labeled.toFormat('dd LLL yyyy'), labeled.toFormat('HH:mm'), status, carriers[carrier]!);
    }).join(''));

    it('is counted as undated when it lies months before every other scan, in the JSON reply and on the page', () => {
      const states = [...dated, ...steps('2026-01-01T00:00:00Z')];
      const json = parseParcelsAppResponse({ carriers, states }, number, identity());
      expect(json).toMatchObject({ current_stage: 'delivered', last_update: '2026-09-24T12:05:00.000Z', undated_event_count: 4 });
      expect(json.events?.map((scan) => scan.description)).toEqual(['Package delivered', 'Colis en cours d\'acheminement', 'Colis pris en charge']);
      const html = parseParcelsAppHtml(page(states), number);
      expect(html).toMatchObject({ undated_event_count: 4, last_update: json.last_update, current_stage: json.current_stage });
      expect(html.events).toEqual(json.events);
    });

    it('is counted as undated on a DPD step among or after the scans of the turn of the year', () => {
      const states = [
        { date: '2025-12-30T17:20:00Z', status: 'Package at the parcel delivery center', carrier: 0 },
        { date: '2025-12-29T15:10:00Z', status: 'Colis pris en charge', carrier: 1 },
        ...steps('2026-01-01T00:00:00Z'),
      ];
      const later = [{ date: '2026-01-02T09:40:00Z', status: 'Package delivered', carrier: 0 }, ...states];
      for (const [rows, stage, last] of [[states, 'in_transit', '2025-12-30T16:20:00.000Z'], [later, 'delivered', '2026-01-02T08:40:00.000Z']] as const) {
        const json = parseParcelsAppResponse({ carriers, states: rows }, number, identity());
        expect(json).toMatchObject({ current_stage: stage, last_update: last, undated_event_count: 4 });
        expect(json.events).toHaveLength(rows.length - 4);
        const html = parseParcelsAppHtml(page([...rows]), number);
        expect(html).toMatchObject({ undated_event_count: 4, last_update: last, current_stage: stage });
      }
    });

    it('keeps another network\'s scan at that minute among the scans of the turn of the year, and any with no other scan', () => {
      const yearEnd = [
        { date: '2026-01-02T09:00:00Z', status: 'Colis livré', carrier: 1 },
        { date: '2026-01-01T00:00:00Z', status: 'Colis en cours d\'acheminement', carrier: 1 },
        { date: '2025-12-31T17:00:00Z', status: 'Colis pris en charge', carrier: 1 },
      ];
      // Sixty days before the first other scan is still within a shipment's span.
      const early = [{ ...dated[2]!, date: '2026-03-02T00:00:00Z' }, { ...yearEnd[1]! }];
      for (const states of [yearEnd, steps('2026-01-01T00:00:00Z'), early, [...dated, ...steps('2026-01-01T00:01:00Z')]]) {
        const json = parseParcelsAppResponse({ carriers, states }, number, identity());
        expect(json.undated_event_count, states[0]!.date).toBeUndefined();
        expect(json.events?.length).toBe(new Set(states.map(({ date, status }) => `${date}|${status}`)).size);
        expect(parseParcelsAppHtml(page(states), number).events).toEqual(json.events);
      }
    });
  });

  it('keeps unknown historical wording pending rather than inheriting delivered', () => {
    const result = parseParcelsAppResponse({ states: [
      { date: '2026-08-18T03:04:00Z', status: 'Delivered by mailbox, PIN: PRIVATE' },
      { date: '2026-08-17T03:04:00Z', status: 'Additional information provided' },
    ] }, number, identity());
    expect(result.current_stage).toBe('delivered');
    expect(result.events?.[1]!.stage).toBe('pending');
    // The delivery keeps its words: a host shows them only to the parcel's owner.
    expect(result.events?.[0]!.description).toBe('Delivered by mailbox, PIN: PRIVATE');
  });

  it('keeps a Quickpac pre-advice from reporting the parcel as delivered', () => {
    // Observed wording (2026-09-21); synthetic number and dates.
    const result = parseParcelsAppResponse({
      carriers: ['Planzer', 'Quickpac'],
      states: [{ date: '2026-06-10T12:22:20Z', carrier: 1, status: 'Shipment recorded by sender (data delivered)' }],
    }, number, identity(), 'Europe/Zurich');
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(result.events?.[0]).toMatchObject({ stage: 'registered', description: 'Shipment recorded by sender (data delivered)' });
  });

  it("reads Quickpac's collection at its pickup point as the delivery", () => {
    const result = parseParcelsAppResponse({ carriers: ['Quickpac', 'Planzer'], states: [
      { date: '2026-06-12T16:17:00Z', carrier: 0, status: 'Packed has been picked up' },
      { date: '2026-06-10T16:07:30Z', carrier: 1, status: 'Ready for pickup' },
    ] }, number, identity(), 'Europe/Zurich');
    expect(result.current_stage).toBe('delivered');
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup']);
  });

  it("reads Planzer's delivery a minute after its parcel is ready at a pickup point as the drop there", () => {
    const states = [
      { date: '2026-06-10T12:01:00Z', carrier: 1, status: 'Delivered' },
      { date: '2026-06-10T12:00:00Z', carrier: 1, status: 'Ready for pickup' },
      { date: '2026-06-10T12:00:00Z', carrier: 0, status: 'Package has been transferred for pickup' },
    ];
    const read = (rows: readonly object[]) => parseParcelsAppResponse({ carriers: ['Quickpac', 'Planzer'], states: rows }, number, identity(), 'Europe/Zurich');
    const dropped = read(states);
    expect(dropped).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(dropped.delivered_at).toBeUndefined();
    expect(read([{ date: '2026-06-12T09:00:00Z', carrier: 0, status: 'Packed has been picked up' }, ...states]).current_stage).toBe('delivered');
    // A delivery an hour later is the collection, and one without a pickup point before it a delivery.
    expect(read([{ date: '2026-06-10T13:00:00Z', carrier: 1, status: 'Delivered' }, ...states.slice(1)]).current_stage).toBe('delivered');
    expect(read(states.slice(0, 1)).current_stage).toBe('delivered');
  });

  it('re-reads each scan in its carrier\'s or location\'s zone instead of the UTC ParcelsApp labels', () => {
    // Live shapes (2026-09-22): the carrier's local clock as "+00:00" or shifted into "+02:00".
    const result = parseParcelsAppResponse({
      carriers: ['India Post', 'Universal Postal Union', 'Swiss Post'],
      states: [
        { date: '2026-06-12T13:30:00+02:00', status: 'Delivered', carrier: 2 },
        { date: '2026-06-11T18:10:00+02:00', status: 'Shipment was sorted', carrier: 1, location: 'Example Parcel Centre, Switzerland' },
        { date: '2026-06-08T15:20:00Z', status: 'Arrived at international sorting center', carrier: 1, location: 'EXAMPLE AIR HUB' },
        { date: '2026-06-05T20:30:00Z', status: 'Item booked', carrier: 0 },
      ],
    }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-06-12T09:30:00.000Z', // Swiss Post: 11:30 in Zurich
      '2026-06-11T14:10:00.000Z', // unmapped carrier, located in Switzerland
      '2026-06-08T15:20:00.000Z', // no zone to resolve: kept as labeled
      '2026-06-05T15:00:00.000Z', // India Post: 20:30 in Kolkata
    ]);
  });

  it('reads Correos de Chile\'s scans on Santiago\'s clock', () => {
    // Correos de Chile's page shows the scan at 10:43, in Chile's summer time.
    for (const name of ['Correos Chile', 'Correos de Chile', 'CorreosChile', 'Chile Post', 'Chile Correos', 'Correos Chile (CorreosChile)']) {
      const payload = { carriers: [name], states: [{ date: '2026-09-11T10:43:00Z', status: 'En tránsito', carrier: 0 }] };
      expect(parseParcelsAppResponse(payload, number, identity()).events?.[0]?.time, name).toBe('2026-09-11T13:43:00.000Z');
    }
  });

  it('reads Correios Brazil\'s scans on Brasília\'s clock, and the sending post\'s on its country\'s', () => {
    // Correios Brazil's own tracker and 17TRACK's -03:00 copies have these digits.
    for (const name of ['Brazil Post', 'Correios Brazil']) {
      const payload = {
        carriers: [name],
        states: [
          { date: '2026-09-29T08:06:00Z', status: 'Item presented to import Customs', carrier: 0, location: 'EXAMPLE CITY, Brazil' },
          { date: '2026-09-14T17:29:00Z', status: 'Need to inform recipient\'s CPF/CNPJ', carrier: 0, location: 'Country, International Treatment Unit' },
          // The sending post's scans: Chile keeps several clocks, so its keeps the wall clock.
          { date: '2026-09-14T17:28:00Z', status: 'Item in transfer - please wait', carrier: 0, location: 'Country, CHILE' },
          // China Post's own acceptance came at 03:35 UTC.
          { date: '2026-09-12T11:35:00Z', status: 'Item posted', carrier: 0, location: 'Country, CHINA' },
        ],
      };
      expect(parseParcelsAppResponse(payload, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`)).toEqual([
        '2026-09-29T11:06:00.000Z', '2026-09-14T20:29:00.000Z', 'local 2026-09-14T17:28:00.000', '2026-09-12T03:35:00.000Z',
      ]);
    }
  });

  it('reads the sending post\'s country Correios Brazil names in Portuguese, also one a Brazilian town shares', () => {
    // Each digit reads 10:00.
    const scans = [
      ['FRANCA, Brazil', '2026-11-07T13:00:00.000Z'], // A town in São Paulo, not France.
      ['Country, TAILANDIA', '2026-11-06T03:00:00.000Z'],
      ['Country, FRANCA', '2026-11-05T09:00:00.000Z'],
      ['Country, JAPÃO', '2026-11-04T01:00:00.000Z'],
      ['Country, ALEMANHA', '2026-11-03T09:00:00.000Z'],
    ];
    const payload = {
      carriers: ['Correios Brazil'],
      states: scans.map(([location, time]) => ({ date: `${time!.slice(0, 10)}T10:00:00Z`, status: 'Item in transfer - please wait', carrier: 0, location })),
    };
    expect(parseParcelsAppResponse(payload, number, identity()).events?.map((scan) => scan.time)).toEqual(scans.map(([, time]) => time));
  });

  it('falls back to the parcel carrier\'s zone when a scan names no usable carrier or place', () => {
    const payload = { carriers: ['Example Parcel Co'], states: [{ date: '2026-06-10T14:05:00+00:00', status: 'Return to sender', carrier: 0 }] };
    expect(parseParcelsAppResponse(payload, number, identity(), 'Europe/Zurich').events?.[0]?.time).toBe('2026-06-10T12:05:00.000Z');
    expect(parseParcelsAppHtml(rendered(row('10 Jun 2026', '14:05', 'Return to sender')), number, 'Europe/Zurich').events?.[0]?.time)
      .toBe('2026-06-10T12:05:00.000Z');
    // With none, ParcelsApp's UTC label is still a wall clock: no instant.
    for (const result of [parseParcelsAppResponse(payload, number, identity()),
      parseParcelsAppHtml(rendered(row('10 Jun 2026', '14:05', 'Return to sender')), number),
      parseParcelsAppHtml(rendered(carrierRow('10 Jun 2026', '14:05', 'Return to sender', 'Example Parcel Co')), number)]) {
      expect(result).toMatchObject({ last_update: null, events: [{ local_time: '2026-06-10T14:05:00.000' }] });
      expect(result.events?.[0]).not.toHaveProperty('time');
    }
  });

  it('keeps a scan located in another country as labeled instead of reading it in the parcel carrier\'s zone', () => {
    // Live shape (2026-09-29): Asendia USA scans on a number filed under Swiss
    // Post, labeled with the UTC instants of Asendia's own feed.
    const times = (payload: Record<string, unknown>) =>
      parseParcelsAppResponse(payload, number, identity(), 'Europe/Zurich').events?.map((scan) => scan.time);
    expect(times(undatedLeg)).toEqual([
      '2026-03-10T18:10:00.000Z', '2026-03-10T15:40:00.000Z', '2026-03-10T06:15:00.000Z',
      '2026-03-10T00:00:00.000Z', // WNDirect, with no location, on Zurich time
      '2026-03-09T21:30:00.000Z',
    ]);
    const read = (location: string, carriers = ['Example Parcel Co']) => parseParcelsAppResponse({
      carriers, states: [{ date: '2026-07-02T18:30:00+00:00', status: 'In transit', carrier: 0, location }],
    }, number, identity(), 'Europe/Zurich').events?.[0];
    const scan = (location: string, carriers?: string[]) => read(location, carriers)?.time;
    // A country with several clocks, by name or code: a catalog carrier keeps
    // its label, and a network outside the catalog its wall clock.
    for (const location of ['EXAMPLE CITY, CA, United States', 'EXAMPLE CITY, CA, US', 'EXAMPLE CITY, Brazil']) {
      expect(scan(location, ['bpost'])).toBe('2026-07-02T18:30:00.000Z');
      expect(read(location)).toMatchObject({ local_time: '2026-07-02T18:30:00.000' });
      expect(read(location)).not.toHaveProperty('time');
    }
    // The parcel carrier's country, or a place with no country it can tell.
    for (const location of ['Example Hub, Switzerland', 'Example Hub', 'Example City, ON']) {
      expect(scan(location)).toBe('2026-07-02T16:30:00.000Z');
    }
    // The country a carrier name ends with is a guess too: it can be a branch.
    expect(scan('EXAMPLE CITY, United States', ['Cainiao (China)'])).toBe('2026-07-02T18:30:00.000Z');
    expect(times({ states: [{ date: '2026-07-02T18:30:00+00:00', status: 'In transit', location: 'EXAMPLE CITY, Brazil' }] }))
      .toEqual([undefined]);
  });

  it('reads every CTTYEX scan on Beijing time, the later ones abroad too, as its tracker prints them', () => {
    // CTTYEX's wording, as its tracker and the aggregators write it; synthetic dates and place.
    const states = [
      { date: '2026-07-08T09:10:00Z', status: 'Item arrives at destination airport', carrier: 0, location: 'EXAMPLE CITY, Germany' },
      { date: '2026-07-06T23:40:00Z', status: 'Departure from the airport of origin domestic', carrier: 0 },
      { date: '2026-07-05T10:00:00Z', status: 'Order information received', carrier: 0 },
    ];
    const json = parseParcelsAppResponse({ carriers: ['CTTYEX'], states }, number, identity(), 'Asia/Shanghai');
    expect(json.events?.map((scan) => [scan.time, scan.local_time])).toEqual([
      ['2026-07-08T01:10:00.000Z', undefined], // China's clock, not its place's
      ['2026-07-06T15:40:00.000Z', undefined],
      ['2026-07-05T02:00:00.000Z', undefined],
    ]);
    expect(json).toMatchObject({ current_stage: 'in_transit', last_update: '2026-07-08T01:10:00.000Z' });
    const html = parseParcelsAppHtml(rendered(carrierRow('08 Jul 2026', '09:10', 'Item arrives at destination airport', 'CTTYEX')
      + carrierRow('06 Jul 2026', '23:40', 'Departure from the airport of origin domestic', 'CTTYEX')), number, 'Asia/Shanghai');
    expect(html.events?.map((scan) => scan.time ?? scan.local_time)).toEqual(['2026-07-08T01:10:00.000Z', '2026-07-06T15:40:00.000Z']);
  });

  it('keeps a scan at a US military post office on its wall clock', () => {
    // APO, FPO and DPO with AA, AE or AP name a region of the US armed forces:
    // "AE" there is not the United Arab Emirates, and the base can be anywhere
    // in the region. Synthetic scans.
    const parse = (location: string) => parseParcelsAppResponse({
      carriers: ['bpost'], states: [{ date: '2026-07-02T18:30:00Z', status: 'Delivered', carrier: 0, location }],
    }, number, identity(), 'Europe/Brussels');
    for (const location of ['Fpo, AE', 'APO, AE 09001', 'DPO AP', 'FPO, AA 34001']) {
      const result = parse(location);
      expect(result.events, location).toEqual([expect.objectContaining({ local_time: '2026-07-02T18:30:00.000', location })]);
      expect(result.events?.[0], location).not.toHaveProperty('time');
      expect(result, location).toMatchObject({ status: 'delivered', last_update: null });
      expect(result, location).not.toHaveProperty('undated_event_count');
    }
    expect(parse('Example City, AE').events?.[0]?.time).toBe('2026-07-02T14:30:00.000Z');
    // A wall clock borrows no zone from its network's scans in the US for it.
    const usps = parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-07-04T09:10:00Z', status: 'Delivered', carrier: 0, location: 'APO, AE 09001' },
      { date: '2026-06-28T07:00:00Z', status: 'Departed', carrier: 0, location: 'EXAMPLE CITY, NY 10001' },
    ] }, number, identity(), 'America/New_York');
    expect(usps.events?.map((scan) => scan.time ?? scan.local_time)).toEqual(['2026-07-04T09:10:00.000', '2026-06-28T11:00:00.000Z']);
  });

  it.each([
    ['DPD UK', '2026-07-02T17:30:00.000Z'],
    ['DPD Germany', '2026-07-02T16:30:00.000Z'],
    ['Hermes UK', '2026-07-02T17:30:00.000Z'],
  ])('lets a scan location refine the country-qualified name %s', (name, local) => {
    const scan = (location?: string) => parseParcelsAppResponse({
      carriers: [name], states: [{ date: '2026-07-02T18:30:00+00:00', status: 'In transit', carrier: 0, ...(location ? { location } : {}) }],
    }, number, identity()).events?.[0]?.time;
    expect(scan()).toBe(local);
    expect(scan('Example Hub, Spain')).toBe('2026-07-02T16:30:00.000Z');
    expect(scan('Example Hub, United States')).toBe('2026-07-02T18:30:00.000Z');
  });

  it('uses a bare brand clock only when all catalog networks agree', () => {
    // DPD's catalog includes the UK, and GLS's Romania, so a bare group name has no single clock.
    const scans = (carriers: string[], dates: string[], extra: Record<string, unknown> = {}) => parseParcelsAppResponse({
      carriers, states: dates.map((date) => ({ date, status: 'In transit', carrier: 0, ...extra })),
    }, number, identity()).events?.map((scan) => scan.time);
    // Its scans keep their wall clocks rather than ParcelsApp's UTC label.
    expect(scans(['DPD Group'], ['2026-07-02T18:30:00+00:00', '2026-01-14T09:15:00+00:00'])).toEqual([undefined, undefined]);
    expect(parseParcelsAppResponse({ carriers: ['DPD Group'], states: [{ date: '2026-07-02T18:30:00+00:00', status: 'In transit', carrier: 0 }] },
      number, identity()).events?.[0]?.local_time).toBe('2026-07-02T18:30:00.000');
    expect(scans(['GLS'], ['2026-07-02T18:30:00+00:00'])).toEqual([undefined]);
    expect(scans(['Hermes'], ['2026-01-14T09:15:00+00:00'])).toEqual(['2026-01-14T08:15:00.000Z']);
    // A network the name or location places elsewhere keeps that country's clock.
    expect(scans(['DPD UK'], ['2026-07-02T18:30:00+00:00'])).toEqual(['2026-07-02T17:30:00.000Z']);
    expect(scans(['DPD Group'], ['2026-07-02T18:30:00+00:00'], { location: 'Example Hub, United Kingdom' }))
      .toEqual(['2026-07-02T17:30:00.000Z']);
    // A location it cannot place may be a network outside the catalog: no brand clock, and the wall clock stays.
    for (const location of ['EXAMPLE CITY, CA, US', 'Example City, ON', 'Example Hub']) {
      expect(scans(['Hermes'], ['2026-07-02T18:30:00+00:00'], { location })).toEqual([undefined]);
    }
    // A name's country can be a branch: the scan's own location comes first.
    expect(scans(['Cainiao (China)'], ['2026-07-02T18:30:00+00:00'], { location: 'Example Hub, Spain' }))
      .toEqual(['2026-07-02T16:30:00.000Z']);
    expect(scans(['Cainiao (China)'], ['2026-07-02T18:30:00+00:00'])).toEqual(['2026-07-02T10:30:00.000Z']);
    // DHL eCommerce keeps no local clock, so the bare brand has no zone of its own.
    expect(scans(['DHL'], ['2026-07-02T18:30:00+00:00'])).toEqual(['2026-07-02T18:30:00.000Z']);
    expect(parseParcelsAppResponse({ carriers: ['DHL'], states: [{ date: '2026-07-02T18:30:00+00:00', status: 'In transit', carrier: 0 }] },
      number, identity(), 'Europe/Zurich').events?.[0]?.time).toBe('2026-07-02T16:30:00.000Z');
  });

  it('reports the carriers it aggregated and resolves a bare brand with the number', () => {
    const reply = (carriers: string[]) => ({
      carriers, services: carriers.map((name) => ({ slug: name.toLowerCase().replace(/ /g, '-'), name, isFinished: true })),
      states: [{ date: '2026-07-02T08:30:00+00:00', status: 'Delivered', carrier: 0 }],
    });
    // A Swiss DPD depot prefix picks DPD Switzerland out of the DPD networks.
    const swiss = '06080000000002';
    expect(parseParcelsAppResponse(reply(['DPD Group']), swiss, identity(swiss))).toMatchObject({
      reported_carriers: ['DPD Group'], discovered_carrier: 'dpd',
    });
    // Another depot matches both DPD networks: the brand stays a hint only.
    const other = '06460000000002';
    const unresolved = parseParcelsAppResponse(reply(['DPD Group']), other, identity(other));
    expect(unresolved.reported_carriers).toEqual(['DPD Group']);
    expect(unresolved.discovered_carrier).toBeUndefined();
    // Of two carriers on one journey, the one whose rules fit the number.
    const journey = reply(['Swiss Post', 'DPD Group']);
    journey.states.push({ date: '2026-07-01T16:00:00+00:00', status: 'In transit', carrier: 1 });
    expect(parseParcelsAppResponse(journey, swiss, identity(swiss)).discovered_carrier).toBe('dpd');
    expect(parseParcelsAppResponse(reply(['Swiss Post']), number, identity()).discovered_carrier).toBe('swiss-post');
  });

  it('takes the hint from the carrier every scan names, not from carriers asked without an answer', () => {
    // Live shape (2026-09-28): the carriers ParcelsApp tried, with every scan from one of them.
    const reply = (carriers: string[], states: Record<string, unknown>[]) => parseParcelsAppResponse({
      carriers, services: carriers.map((name) => ({ slug: name.toLowerCase(), name })), states,
    }, '123456784', identity('123456784'));
    const scan = (carrier?: number) => ({ date: '2026-07-02T08:30:00+00:00', status: 'Shipment in transit', ...(carrier === undefined ? {} : { carrier }) });
    expect(reply(['TNT', 'TNT', 'Example Transport'], [scan(0), scan(1)])).toMatchObject({
      reported_carriers: ['TNT', 'Example Transport'], discovered_carrier: 'tnt',
    });
    expect(reply(['TNT', 'Example Transport'], [scan(0), scan(1)]).discovered_carrier).toBeUndefined();
    expect(reply(['TNT', 'Example Transport'], [scan(0), scan()]).discovered_carrier).toBeUndefined();
    expect(reply(['Example Transport', 'TNT'], [scan(0)]).discovered_carrier).toBeUndefined();
    // Its link to another tracker is listed as "url", which names no carrier.
    expect(reply(['TNT', 'url'], [scan(0), scan()])).toMatchObject({ reported_carriers: ['TNT'], discovered_carrier: 'tnt' });
  });

  it('takes the customs agent whose rows are the whole history over the number\'s own carrier, which has none yet', () => {
    const reference = 'CNPRT00000001234000000001';
    const reply = (rows: number[]) => parseParcelsAppResponse({ carriers: ['Cainiao', 'EcoScooting', 'CACESA Logistics'], destinationCode: 'PT',
      states: rows.map((carrier, index) => ({ date: `2026-07-0${9 - index}T08:30:00Z`, status: `Example step ${index}`, carrier })) },
    reference, identity(reference), 'UTC').discovered_carrier;
    expect(reply([2, 2])).toBe('cacesa');
    // Once Ecoscooting has a row, or Cainiao's line alone has them, the number's own carrier stays the hint.
    for (const rows of [[1, 2], [1, 1], [0, 0]]) expect(reply(rows), String(rows)).toBe('ecoscooting');
  });

  it('takes the carrier every scan names over a listed one with no scan whose check digit holds by chance', () => {
    // Ten digits whose DHL Express check digit holds, so the list alone gives DHL Express.
    const digits = '1234567891';
    const reply = (carriers: string[]) => parseParcelsAppResponse({
      carriers, services: carriers.map((name) => ({ slug: name.toLowerCase(), name })),
      states: [
        { date: '2026-07-03T08:30:00+00:00', status: 'Departed from origin facility', carrier: 1 },
        { date: '2026-07-02T08:30:00+00:00', status: 'Shipment information received', carrier: 1 },
      ],
    }, digits, identity(digits));
    expect(reply(['DHL Express', 'Yanwen Logistics'])).toMatchObject({
      reported_carriers: ['DHL Express', 'Yanwen Logistics'], discovered_carrier: 'yanwen',
    });
    // Cainiao follows parcels under a partner's number: the listed carrier stays the hint.
    expect(reply(['DHL Express', 'Cainiao']).discovered_carrier).toBe('dhl-express');
  });

  it('takes the carrier listed beside Boxtal, whose tracker does not know the carrier\'s number, though every scan names Boxtal', () => {
    const digits = '10000001';
    const reply = parseParcelsAppResponse({ carriers: ['Mondial Relay', 'Boxtal'], states: [
      { date: '2026-07-03T08:30:00+00:00', status: 'In transit', carrier: 1 },
      { date: '2026-07-02T08:30:00+00:00', status: 'Shipment information received', carrier: 1 },
    ] }, digits, identity(digits));
    expect(reply).toMatchObject({ reported_carriers: ['Mondial Relay', 'Boxtal'], discovered_carrier: 'mondial-relay' });
  });

  it('reads scans named "Finland Post" on Posti\'s clock and proposes Posti', () => {
    // The name is the catalog's Posti, so its scans take the carrier's zone
    // before their own location, as every catalog carrier's do.
    const finnish = 'RR123456785FI';
    const reply = (carriers: string[]) => parseParcelsAppResponse({
      carriers,
      states: [
        { date: '2026-07-03T14:20:00+00:00', status: 'Item has left the country of origin', carrier: 0, location: 'Example Hub, Germany' },
        { date: '2026-07-02T18:30:00+00:00', status: 'Item is being transported', carrier: 0 },
        { date: '2026-01-14T09:15:00+00:00', status: 'Item registered', carrier: 0 },
      ],
    }, finnish, identity(finnish));
    const named = reply(['Finland Post']);
    expect(named.events?.map((scan) => scan.time)).toEqual([
      '2026-07-03T11:20:00.000Z', // located abroad, still 14:20 in Helsinki
      '2026-07-02T15:30:00.000Z', // summer: EEST
      '2026-01-14T07:15:00.000Z', // winter: EET
    ]);
    expect(named).toMatchObject({ reported_carriers: ['Finland Post'], discovered_carrier: 'posti' });
    expect(reply(['Posti']).events?.map((scan) => scan.time)).toEqual(named.events?.map((scan) => scan.time));
    // A second listed name, here the postal union's feed, changes nothing when every scan names Finland Post.
    expect(reply(['Finland Post', 'Universal Postal Union'])).toMatchObject({
      reported_carriers: ['Finland Post', 'Universal Postal Union'], discovered_carrier: 'posti',
    });
    // A name outside the catalog takes its location's clock, or keeps its wall clock.
    expect(reply(['Example Parcel Co']).events?.map((scan) => scan.time ?? scan.local_time)).toEqual([
      '2026-07-03T12:20:00.000Z', '2026-07-02T18:30:00.000', '2026-01-14T09:15:00.000',
    ]);
  });

  it('reads scans named "Spain Post" on Correos\'s Madrid clock and proposes Correos', () => {
    // ParcelsApp relays Correos' wall clocks labelled as UTC, under its own name for the operator.
    const spanish = 'RR123456785ES';
    const reply = parseParcelsAppResponse({
      carriers: ['Spain Post'],
      states: [
        { date: '2026-07-02T18:30:00Z', status: 'En reparto', carrier: 0, location: '2830594' },
        { date: '2026-01-14T09:15:00Z', status: 'Admitido', carrier: 0 },
      ],
    }, spanish, identity(spanish));
    expect(reply.events?.map((scan) => scan.time)).toEqual([
      '2026-07-02T16:30:00.000Z', // summer: CEST
      '2026-01-14T08:15:00.000Z', // winter: CET
    ]);
    expect(reply).toMatchObject({ reported_carriers: ['Spain Post'], discovered_carrier: 'correos-spain' });
  });

  it('reads Correos\'s copies of an origin post\'s scans on that post\'s clock', () => {
    const times = (item: string) => parseParcelsAppResponse({
      carriers: ['Spain Post'],
      states: [
        { date: '2026-10-05T09:11:05Z', status: 'Llegada a oficina de cambio', carrier: 0 },
        { date: '2026-09-30T09:00:00Z', status: 'Customs processing completed. The shipment has completed the customs export process at origin', carrier: 0 },
        { date: '2026-09-29T17:01:00Z', status: 'En aduana de origen', carrier: 0 },
        { date: '2026-09-29T16:56:00Z', status: 'En oficina de cambio', carrier: 0 },
      ],
    }, item, identity(item)).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // The S10 code's suffix names the origin; Correos's own scans stay on Madrid's clock.
    expect(times('RR123456785IN')).toEqual(['2026-10-05T07:11:05.000Z', '2026-09-30T03:30:00.000Z', '2026-09-29T11:31:00.000Z', '2026-09-29T11:26:00.000Z']);
    // An origin on several clocks gives its main one, and Spain's own items keep Madrid's.
    expect(times('RR123456785US')).toEqual(['2026-10-05T07:11:05.000Z', '2026-09-30T13:00:00.000Z', '2026-09-29T21:01:00.000Z', '2026-09-29T20:56:00.000Z']);
    expect(times('RR123456785ES')).toEqual(['2026-10-05T07:11:05.000Z', '2026-09-30T07:00:00.000Z', '2026-09-29T15:01:00.000Z', '2026-09-29T14:56:00.000Z']);
    // The rendered page gives the same instants.
    const page = identity('RR123456785IN').replace('</table>', `</table><ul class="events">${
      carrierRow('29 Sep 2026', '17:01', 'En aduana de origen', 'Spain Post')}${carrierRow('29 Sep 2026', '16:56', 'En oficina de cambio', 'Spain Post')}</ul>`);
    expect(parseParcelsAppHtml(page, 'RR123456785IN').events?.map((scan) => scan.time))
      .toEqual(['2026-09-29T11:31:00.000Z', '2026-09-29T11:26:00.000Z']);
  });

  it("reads Correo Uruguayo's copies of a sending post's scans on the clock of the country they name", () => {
    const time = (location: string) => parseParcelsAppResponse({
      carriers: ['Correo Uruguayo'], originCode: 'CN', destinationCode: 'UY',
      states: [{ date: '2026-10-10T13:51:00Z', status: 'ADMISION PAIS DE ORIGEN', carrier: 0, location }],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // China Post's own row of the posting is at 05:51 UTC.
    expect(time('CHINA')).toEqual(['2026-10-10T05:51:00.000Z']);
    // A country of several clocks leaves the wall clock; Correo Uruguayo's own scans stay on Montevideo's.
    expect(time('UNITED STATES')).toEqual(['local 2026-10-10T13:51:00.000']);
    expect(time('MONTEVIDEO')).toEqual(['2026-10-10T16:51:00.000Z']);
  });

  it("reads Slovak Post's copy of a sending post's posting on the clock of the country it names", () => {
    const time = (location?: string) => parseParcelsAppResponse({
      carriers: ['Taiwan Post - Chunghwa Post', 'Slovakia Post'], originCode: 'TW', destinationCode: 'SK',
      states: [{ date: '2026-11-02T09:25:14Z', status: 'Posted at post office', carrier: 1, ...(location ? { location } : {}) }],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Slovak Post's own row of the posting states +08:00.
    expect(time('TAIWAN')).toEqual(['2026-11-02T01:25:14.000Z']);
    expect(time()).toEqual(['2026-11-02T08:25:14.000Z']);
  });

  it("reads Greenland Post's copies of a post's scans abroad on the clock of the country they name", () => {
    const time = (location?: string) => parseParcelsAppResponse({
      carriers: ['Greenland Post'], originCode: 'PL', destinationCode: 'GL',
      states: [{ date: '2026-11-11T19:59:00Z', status: 'Item into bag. The item has been delivered to the carrier.', carrier: 0, ...(location ? { location } : {}) }],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Poczta Polska's own row of the dispatch is at 18:59 UTC; read on Nuuk's clock it came three hours later.
    expect(time('Exchange office, Poland')).toEqual(['2026-11-11T18:59:00.000Z']);
    expect(time('Exchange office, Denmark')).toEqual(['2026-11-11T18:59:00.000Z']);
    // Its own scans, at home or without a place, stay on Nuuk's.
    expect(time('Nuuk, Greenland')).toEqual(['2026-11-11T21:59:00.000Z']);
    expect(time()).toEqual(['2026-11-11T21:59:00.000Z']);
  });

  it("reads La Poste's scans abroad and overseas from the wall clock ParcelsApp gives them there", () => {
    const times = (tracked: string, rows: readonly (readonly [location: string, digits: string])[]) => parseParcelsAppResponse({
      carriers: ['La Poste'], originCode: 'CN', destinationCode: 'RE',
      states: rows.map(([location, digits]) => ({ date: `${digits}Z`, status: 'Your shipment is in transit', carrier: 0, location })),
    }, tracked, identity(tracked)).events?.map((scan) => [scan.time ?? `local ${scan.local_time}`, scan.time_zone]);
    // A letter China Post accepted at 10:13 in China, 02:13 UTC: La Poste shows that wall clock as 10:13 UTC, 18:13 in China.
    // La Poste's own scan in Réunion, at 09:58 UTC, keeps its instant; an American office's clock is unknown.
    expect(times('LA000000014CN', [['Reunion', '2026-12-21T13:58:56'], ['United States', '2026-12-10T08:00:00'], ['China', '2026-12-09T18:13:00']])).toEqual([
      ['2026-12-21T09:58:56.000Z', 'Indian/Reunion'], ['local 2026-12-10T08:00:00.000', undefined], ['2026-12-09T02:13:00.000Z', 'Asia/Shanghai'],
    ]);
    // On a Colissimo parcel La Poste puts Paris's offset on the partner's wall clock: 10:13 in China is 09:13 UTC, 17:13 there.
    expect(times('CA000000014CN', [['China', '2026-12-09T17:13:00']])).toEqual([['2026-12-09T02:13:00.000Z', 'Asia/Shanghai']]);
    // Another number names no product, so its scan keeps the instant; one in France is on Paris's clock.
    expect(times(number, [['France', '2026-12-10T10:00:00'], ['China', '2026-12-09T17:03:00']])).toEqual([
      ['2026-12-10T09:00:00.000Z', 'Europe/Paris'], ['2026-12-09T09:03:00.000Z', 'Asia/Shanghai'],
    ]);
  });

  it("reads DHL Paket's scans in another country on that country's clock, as DHL's own tracker does", () => {
    const time = (location: string) => parseParcelsAppResponse({
      carriers: ['Deutsche Post - DHL Paket'],
      states: [{ date: '2026-11-14T03:29:00Z', status: 'Die Sendung ist im Zielland/Zielgebiet eingetroffen', carrier: 0, location }],
    }, number, identity()).events?.map((scan) => [scan.time ?? `local ${scan.local_time}`, scan.time_zone]);
    // DHL's tracker states 03:29+01:00 for its arrival in Portugal, where the partner's own scan is at 03:29 Lisbon time.
    expect(time('Portugal')).toEqual([['2026-11-14T03:29:00.000Z', 'Europe/Lisbon']]);
    expect(time('Deutschland')).toEqual([['2026-11-14T02:29:00.000Z', 'Europe/Berlin']]);
    expect(time('Canada')).toEqual([['local 2026-11-14T03:29:00.000', undefined]]);
  });

  it('keeps the day alone of a DHL row at midnight that names its own day', () => {
    const rows = (date: string, status: string) => parseParcelsAppResponse({
      carriers: ['Deutsche Post - DHL Paket'], states: [{ date, status, carrier: 0 }],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    expect(rows('2026-11-17T00:00:00Z', 'Ihre Sendung wurde am 17.11.2026 im Briefzentrum bearbeitet')).toEqual(['local 2026-11-17']);
    expect(rows('2026-11-17T00:00:00Z', 'The item was posted on 17.11.2026.')).toEqual(['local 2026-11-17']);
    // Another day, or a minute of its own, is a scan's clock.
    expect(rows('2026-11-18T00:00:00Z', 'Die Sendung wurde am 17.11.2026 eingeliefert.')).toEqual(['2026-11-17T23:00:00.000Z']);
    expect(rows('2026-11-17T10:12:00Z', 'Die Sendung wurde am 17.11.2026 ausgeliefert.')).toEqual(['2026-11-17T09:12:00.000Z']);
  });

  it("reads DHL Paket's record of the recipient's order on Germany's clock, whatever country it names", () => {
    const rows = parseParcelsAppResponse({
      carriers: ['Deutsche Post - DHL Paket'], destinationCode: 'IE',
      states: [
        { date: '2026-12-03T19:33:41Z', status: 'Die Sendung wurde elektronisch angekündigt.', carrier: 0 },
        { date: '2026-12-03T19:33:40Z', status: 'Der Empfänger hat Änderungen in der Zustellung beauftragt', carrier: 0, location: 'Irland' },
      ],
    }, number, identity()).events?.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis]);
    // DHL logs it beside its announcement, a second apart: read on Dublin's clock, it came an hour after it.
    expect(rows).toEqual([
      ['2026-12-03T18:33:41.000Z', 'Europe/Berlin', 'carrier'],
      ['2026-12-03T18:33:40.000Z', 'Europe/Berlin', 'carrier'],
    ]);
  });

  it("reads Shouwu's dates as the epoch Shouwu stores", () => {
    const times = parseParcelsAppResponse({
      carriers: ['Shouwu Express'], originCode: 'CN', destinationCode: 'US',
      states: [
        { date: '2026-10-31T22:28:42Z', status: 'Flight arrival', carrier: 0 },
        { date: '2026-10-31T08:00:26Z', status: 'Flight departure', carrier: 0 },
        { date: '2026-10-26T06:43:03Z', status: 'Shipment information received', carrier: 0 },
      ],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Shouwu's own tracker dates its rows in China and Hong Kong at these instants to the second.
    expect(times).toEqual(['2026-10-31T22:28:42.000Z', '2026-10-31T08:00:26.000Z', '2026-10-26T06:43:03.000Z']);
  });

  it("reads BUFFALO's rows as the UTC instants they are", () => {
    const times = parseParcelsAppResponse({
      carriers: ['Buffaloex'], originCode: 'CN', destinationCode: 'ZA',
      states: [
        { date: '2026-12-10T08:15:00Z', status: 'In container', location: 'Sample City, South Africa', carrier: 0 },
        { date: '2026-12-01T03:02:00Z', status: 'Example', location: 'Sample City, China', carrier: 0 },
      ],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Yanwen's own rows date the hand-over to BUFFALO two minutes before BUFFALO's intake on this reading.
    expect(times).toEqual(['2026-12-10T08:15:00.000Z', '2026-12-01T03:02:00.000Z']);
  });

  it("reads DTDC's rows as the UTC instants they are", () => {
    const rows = parseParcelsAppResponse({
      carriers: ['DTDC'], originCode: 'IN', destinationCode: 'IN',
      states: [
        { date: '2026-12-10T05:12:41Z', status: 'Out for Delivery', location: 'DELHI', carrier: 0 },
        { date: '2026-12-09T13:36:08Z', status: 'Booked', location: 'MUMBAI', carrier: 0 },
      ],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // DTDC's own tracker has the round at 10:42 in India.
    expect(rows).toEqual(['2026-12-10T05:12:41.000Z', '2026-12-09T13:36:08.000Z']);
  });

  it("reads Turkish Cargo's booking as the UTC instant it is", () => {
    const rows = parseParcelsAppResponse({
      carriers: ['Turkish Cargo'], originCode: 'CA', destinationCode: 'IN',
      states: [{
        date: '2026-12-09T19:21:08Z', carrier: 0, location: 'Ataturk (IST), Istanbul, Turkey',
        status: 'Shipment Booked. 1 Pieces/10 kg. Flight TK9999 IST → BLR. ETD 12-Dec-2026 04:10:00. ETA 12-Dec-2026 14:10:00',
      }],
    }, number, identity()).events?.map((scan) => [scan.time, scan.time_zone]);
    // Turkish Cargo's own tracker dates the same booking at 22:21:08 on its clock in Istanbul.
    expect(rows).toEqual([['2026-12-09T19:21:08.000Z', undefined]]);
  });

  it("reads the rest of Turkish Cargo's feed as UTC instants, and leaves its bookings out once the freight moved", () => {
    const fra = 'Frankfurt Main (FRA), Frankfurt, Germany', ist = 'Ataturk (IST), Istanbul, Turkey';
    const leg = (flight: string, route: string) => `1 Pieces/10 kg. Flight ${flight} ${route}. ETD 12-Dec-2026 04:10:00. ETA 12-Dec-2026 09:40:00`;
    const reply = {
      carriers: ['Turkish Cargo'], originCode: 'DE', destinationCode: 'IN',
      states: [
        { date: '2026-12-12T01:10:00Z', carrier: 0, location: ist, status: `Shipment Departed. ${leg('TK9998', 'IST → DEL')}` },
        // A booking written again after the freight left its first airport.
        { date: '2026-12-11T16:58:53Z', carrier: 0, location: ist, status: `Shipment Booked. ${leg('TK9998', 'IST → DEL')}` },
        { date: '2026-12-10T17:17:00Z', carrier: 0, location: fra, status: 'Shipment Accepted. 1 Pieces/10 kg' },
        { date: '2026-12-09T10:21:08Z', carrier: 0, location: fra, status: `Shipment Booked. ${leg('TK9997', 'FRA → IST')}` },
      ],
    };
    const rows = (payload: typeof reply) => parseParcelsAppResponse(payload, number, identity()).events
      ?.map((scan) => [scan.description?.slice(0, 17), scan.time, scan.time_zone]);
    // Turkish Cargo's own tracker dates the same acceptance and departure at these minutes on the airports' clocks;
    // read on Istanbul's clock, each came three hours early.
    expect(rows(reply)).toEqual([
      ['Shipment Departed', '2026-12-12T01:10:00.000Z', undefined],
      ['Shipment Accepted', '2026-12-10T17:17:00.000Z', undefined],
    ]);
    // Before the freight moves, the bookings are the waybill's start.
    expect(rows({ ...reply, states: reply.states.filter(({ status }) => status.startsWith('Shipment Booked')) })).toEqual([
      ['Shipment Booked. ', '2026-12-11T16:58:53.000Z', undefined],
      ['Shipment Booked. ', '2026-12-09T10:21:08.000Z', undefined],
    ]);
    // The rendered page gives the same rows.
    const page = rendered(reply.states.map(({ date, status }) =>
      carrierRow(DateTime.fromISO(date, { zone: 'utc' }).toFormat('dd LLL yyyy'), date.slice(11, 16), status, 'Turkish Cargo')).join(''));
    expect(parseParcelsAppHtml(page, number).events?.map((scan) => [scan.description?.slice(0, 17), scan.time]))
      .toEqual([['Shipment Departed', '2026-12-12T01:10:00.000Z'], ['Shipment Accepted', '2026-12-10T17:17:00.000Z']]);
    // A wording without the feed's pieces and weight keeps Turkish Cargo's clock.
    expect(rows({ ...reply, states: [{ date: '2026-12-10T17:17:00Z', carrier: 0, location: fra, status: 'Shipment Accepted' }] }))
      .toEqual([['Shipment Accepted', '2026-12-10T14:17:00.000Z', 'Europe/Istanbul']]);
  });

  it("reads an airline's air waybill feed as UTC instants and its cargo delivery as an air leg", () => {
    const icn = 'Incheon Intl (ICN), Seoul, South Korea', hkg = 'Hong Kong Intl (HKG), Hong Kong';
    const rows = parseParcelsAppResponse({
      carriers: ['Korean Air Cargo'], originCode: 'KR', destinationCode: 'HK',
      states: [
        { date: '2026-12-10T23:14:00Z', status: 'Cargo Delivered. Flight KE0313', carrier: 0, location: hkg },
        { date: '2026-12-10T18:26:00Z', status: 'Consignee Notified', carrier: 0, location: hkg },
        { date: '2026-12-10T17:31:00Z', status: 'Arrived. Flight KE0313', carrier: 0, location: hkg },
        { date: '2026-12-10T13:15:00Z', status: 'Departed. Flight KE0313', carrier: 0, location: icn },
        { date: '2026-12-10T08:33:00Z', status: 'Received', carrier: 0, location: icn },
        { date: '2026-12-10T06:39:00Z', status: 'Freight on Hand', carrier: 0, location: icn },
        { date: '2026-12-01T11:36:00Z', status: 'Booked. Flight KE0313', carrier: 0, location: icn },
      ],
    }, number, identity()).events?.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`, scan.stage]);
    // LX Pantos's own departure from Incheon and arrival in Hong Kong are at 13:15Z and 17:31Z: read on Seoul's clock,
    // the feed's came nine hours before them.
    expect(rows).toEqual([
      ['Cargo Delivered. Flight KE0313', '2026-12-10T23:14:00.000Z', 'in_transit'],
      ['Consignee Notified', '2026-12-10T18:26:00.000Z', 'pending'],
      ['Arrived. Flight KE0313', '2026-12-10T17:31:00.000Z', 'in_transit'],
      ['Departed. Flight KE0313', '2026-12-10T13:15:00.000Z', 'in_transit'],
      ['Received', '2026-12-10T08:33:00.000Z', 'pending'],
      ['Freight on Hand', '2026-12-10T06:39:00.000Z', 'in_transit'],
      ['Booked. Flight KE0313', '2026-12-01T11:36:00.000Z', 'pending'],
    ]);
  });

  it("keeps the wall clock of Albania Post's relays of a foreign post's scans", () => {
    const time = (location: string) => parseParcelsAppResponse({
      carriers: ['Universal Postal Union', 'Albania Post', 'Finland Post'], originCode: 'AL', destinationCode: 'FI',
      states: [{ date: '2026-10-29T21:08:00Z', status: 'Objekti u pranua ne zyren e shkembimit / Receive item at office of exchange', carrier: 1, location }],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Finland Post's own arrival in the country came at 17:08:59 UTC, hours before either reading.
    expect(time('Finland')).toEqual(['local 2026-10-29T21:08:00.000']);
    expect(time('EXAMPLE OFFICE, TIRANA')).toEqual(['2026-10-29T20:08:00.000Z']);
  });

  it("reads Azerbaijan Post's copies of a sending post's scans on the clock of the country before the office", () => {
    const time = (location: string, carrier = 1) => parseParcelsAppResponse({
      carriers: ['Universal Postal Union', 'Azerbaijan Post'], origin: 'Latvia', destination: 'Azerbaijan',
      states: [{ date: '2026-10-29T19:14:00Z', status: 'Arrived at the sender country\'s exchange point', carrier, location }],
    }, number, identity()).events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Latvian Post's and UPU's rows of the same scan at Riga's office of exchange are at 17:14 UTC.
    expect(time('LATVIA: LVRIXA')).toEqual(['2026-10-29T17:14:00.000Z']);
    expect(time('LATVİYA: Latvia')).toEqual(['2026-10-29T17:14:00.000Z']);
    // Its own scans name a town before the office, on Baku's clock, as does UPU's copy at Baku's office of exchange.
    expect(time('Baku: AZBAKA')).toEqual(['2026-10-29T15:14:00.000Z']);
    expect(time('BAKU A OE AND MU, Azerbaijan', 0)).toEqual(['2026-10-29T15:14:00.000Z']);
    // A country of several clocks leaves the wall clock.
    expect(time('RUSSIA: RUMOWA')).toEqual(['local 2026-10-29T19:14:00.000']);
  });

  it('says how it chose the zone it read a scan on', () => {
    const clock = (carrier: string, location?: string) => parseParcelsAppResponse({
      carriers: [carrier], states: [{ date: '2026-10-29T19:14:00Z', status: 'Item accepted', carrier: 0, ...(location ? { location } : {}) }],
    }, number, identity()).events?.map(({ time, time_zone, time_zone_basis }) => ({ time, time_zone, time_zone_basis }));
    expect(clock('Universal Postal Union', 'EXAMPLE, Latvia')).toEqual([{ time: '2026-10-29T17:14:00.000Z', time_zone: 'Europe/Riga', time_zone_basis: 'place' }]);
    expect(clock('Royal Mail')).toEqual([{ time: '2026-10-29T19:14:00.000Z', time_zone: 'Europe/London', time_zone_basis: 'carrier' }]);
    // Nothing placed it, so it keeps ParcelsApp's label.
    expect(clock('Universal Postal Union')).toEqual([{ time: '2026-10-29T19:14:00.000Z', time_zone: 'UTC', time_zone_basis: 'label' }]);
    // Austrian Post's dates are its instants.
    expect(clock('Austrian Post')).toEqual([{ time: '2026-10-29T19:14:00.000Z' }]);
  });

  it('reads scans named "Evri" on Evri UK\'s London clock and proposes Evri UK', () => {
    // Live shape (2026-10-16): Evri UK's wall clocks labelled "+00:00", an hour
    // after the instants of Evri UK's own history in summer.
    const barcode = 'H00A0A0000000002';
    const reply = parseParcelsAppResponse({
      carriers: ['Evri'],
      states: [
        { date: '2026-07-02T18:30:00+00:00', status: 'We\'re processing your parcel at our hub', carrier: 0 },
        { date: '2026-01-14T09:15:00+00:00', status: 'We\'re expecting your parcel to arrive with us soon', carrier: 0 },
      ],
    }, barcode, identity(barcode));
    expect(reply.events?.map((scan) => scan.time)).toEqual(['2026-07-02T17:30:00.000Z', '2026-01-14T09:15:00.000Z']);
    expect(reply).toMatchObject({ reported_carriers: ['Evri'], discovered_carrier: 'evri-uk' });
  });

  it('reads FedEx Cross Border scans on the clock of the hub their location names, not London\'s', () => {
    // Live shape: FedEx International Connect's hub clocks labelled UTC. Its own tracker states the Dutch scans an
    // hour earlier, and the British ones at the same digits in winter; a scan without a place keeps its wall clock.
    const reply = parseParcelsAppResponse({ carriers: ['FedEx Cross Border'], states: [
      { date: '2026-12-03T10:12:00Z', status: 'International hub', carrier: 0 },
      { date: '2026-12-02T08:59:07Z', status: 'Site scan', location: 'EXAMPLE TOWN, AB1 2CD, GB', carrier: 0 },
      { date: '2026-11-30T16:05:00Z', status: 'Customs cleared', location: 'AMSTERDAM, NL', carrier: 0 },
      { date: '2026-11-27T14:30:45Z', status: 'Shipment manifested for departure', location: 'EXAMPLE TOWN, 1234AB, NL', carrier: 0 },
    ] }, number, identity());
    expect(reply.events?.map((scan) => [scan.time ?? scan.local_time, scan.time_zone, scan.time_zone_basis])).toEqual([
      ['2026-12-03T10:12:00.000', undefined, undefined],
      ['2026-12-02T08:59:07.000Z', 'Europe/London', 'place'],
      ['2026-11-30T15:05:00.000Z', 'Europe/Amsterdam', 'place'],
      ['2026-11-27T13:30:45.000Z', 'Europe/Amsterdam', 'place'],
    ]);
  });

  it('reads DHL Express scans on the clock of the facility their location names', () => {
    // Live shape (2026-10-06): the facility's clock labeled UTC. Ship24 gives the
    // same clocks with the offsets below.
    const state = (location?: string, date = '2026-10-05T12:00:00Z') => ({ date, status: 'Processed', carrier: 0, ...(location ? { location } : {}) });
    const scans = (states: unknown[], carriers = ['DHL Express']) => parseParcelsAppResponse({ carriers, states }, number, identity());
    const scan = (location?: string, carriers?: string[]) => scans([state(location)], carriers).events?.[0]?.time;
    expect(scan('EXAMPLE CITY - FRANCE')).toBe('2026-10-05T10:00:00.000Z');
    expect(scan('EXAMPLE CITY - NETHERLANDS, THE')).toBe('2026-10-05T10:00:00.000Z');
    expect(scan('EXAMPLE-CITY - UK')).toBe('2026-10-05T11:00:00.000Z');
    expect(scan('EXAMPLE HUB - Ohio - USA')).toBe('2026-10-05T16:00:00.000Z');
    expect(scan('EXAMPLE GATEWAY - California - USA')).toBe('2026-10-05T19:00:00.000Z');
    expect(scan('EXAMPLE CITY - VIRGINIA,VA - USA')).toBe('2026-10-05T16:00:00.000Z');
    expect(scan('EXAMPLE CITY - ON - CANADA')).toBe('2026-10-05T16:00:00.000Z');
    expect(scan('EXAMPLE SERVICE AREA - ONTARIO - CANADA')).toBe('2026-10-05T16:00:00.000Z');
    expect(scan('TENERIFE - SPAIN')).toBe('2026-10-05T11:00:00.000Z');
    // The shape is DHL Express's own: another carrier's label stands.
    expect(scan('EXAMPLE CITY - FRANCE', ['bpost'])).toBe('2026-10-05T12:00:00.000Z');
  });

  it('gives no instant to a DHL Express clock whose facility it cannot place', () => {
    const state = (location: string | undefined, date: string) => ({ date, status: 'Processed', carrier: 0, ...(location ? { location } : {}) });
    const scans = (states: unknown[]) => parseParcelsAppResponse({ carriers: ['DHL Express'], states }, number, identity());
    // An older one is left out and counted.
    const earlier = scans([state('EXAMPLE CITY - FRANCE', '2026-10-05T12:00:00Z'), state('EXAMPLE CITY - USA', '2026-10-03T12:00:00Z')]);
    expect(earlier).toMatchObject({ undated_event_count: 1, last_update: '2026-10-05T10:00:00.000Z' });
    expect(earlier.events).toHaveLength(1);
    // The latest one leaves the reply unable to say where the parcel is, whatever the order of its states.
    for (const location of ['EXAMPLE CITY - USA', 'EXAMPLE CITY - EXAMPLELAND', 'EXAMPLE CITY', undefined]) {
      expect(() => scans([state(location, '2026-10-05T12:00:00Z')])).toThrow(IndeterminateError);
      expect(() => scans([state('EXAMPLE CITY - FRANCE', '2026-10-03T12:00:00Z'), state(location, '2026-10-05T12:00:00Z')])).toThrow(IndeterminateError);
    }
    // The rendered page prints no location at all.
    expect(() => parseParcelsAppHtml(rendered(carrierRow('05 Oct 2026', '12:00', 'Processed', 'DHL Express')), number)).toThrow(IndeterminateError);
  });

  it('keeps the UTC instants ParcelsApp gives TNT international scans', () => {
    // Checked against tnt.com's offsets (2026-09-28); a TNT France number keeps the French clock.
    const scan = (trackingNumber: string) => parseParcelsAppResponse({
      carriers: ['TNT'], states: [{ date: '2026-07-02T11:20:00+00:00', status: 'Shipment in transit', carrier: 0, location: 'Example Hub, China' }],
    }, trackingNumber, identity(trackingNumber)).events?.[0]?.time;
    expect(scan('123456784')).toBe('2026-07-02T11:20:00.000Z');
    expect(scan('1000000000000001')).toBe('2026-07-02T09:20:00.000Z');
  });

  it.each(['json', 'html'])('keeps the UTC instants ParcelsApp gives Paack scans, with the stages of Paack\'s own lookup (%s)', (transport) => {
    // Live shape (2026-10-07): Paack's labels at Paack's own instants, located
    // only by country. Read on the Paris clock they came out two hours early.
    const states = [
      { date: '2026-07-02T15:40:00Z', status: 'In Paack’s distribution centre', carrier: 0, location: 'FR' },
      { date: '2026-07-02T09:15:00Z', status: 'Order details received', carrier: 0, location: 'FR' },
    ];
    const page = rendered([carrierRow('02 Jul 2026', '15:40', 'In Paack’s distribution centre', 'Paack'),
      carrierRow('02 Jul 2026', '09:15', 'Order details received', 'Paack')].join(''));
    const result = transport === 'json'
      ? parseParcelsAppResponse({ carriers: ['Paack'], states }, number, identity(), 'Europe/Paris')
      : parseParcelsAppHtml(page, number, 'Europe/Paris');
    expect(result.events?.map((scan) => [scan.time, scan.description, scan.stage, scan.stage_source])).toEqual([
      ['2026-07-02T15:40:00.000Z', 'Shipment accepted', 'accepted', 'carrier_map'],
      ['2026-07-02T09:15:00.000Z', 'Shipment registered', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', discovered_carrier: 'paack' });
  });

  it("reads the French labels ParcelsApp relays for Paack in a French lookup as Paack's own lookup does", () => {
    const states = [
      { date: '2026-07-04T15:20:00Z', status: 'Livré', carrier: 0, location: 'FR' },
      { date: '2026-07-04T08:30:00Z', status: 'Conducteur assigné', carrier: 0, location: 'FR' },
      { date: '2026-07-04T06:10:00Z', status: 'En cours', carrier: 0, location: 'FR' },
      { date: '2026-07-03T00:40:00Z', status: 'A été reprogrammé', carrier: 0, location: 'FR' },
      { date: '2026-07-02T15:40:00Z', status: 'Dans le centre de distribution de Paack', carrier: 0, location: 'FR' },
      { date: '2026-07-02T09:15:00Z', status: 'Détails de la commande reçus', carrier: 0, location: 'FR' },
    ];
    const result = parseParcelsAppResponse({ carriers: ['Paack'], states }, number, identity(), 'Europe/Paris');
    expect(result.events?.map((scan) => [scan.description, scan.stage, scan.stage_source])).toEqual([
      ['Delivered', 'delivered', 'carrier_map'],
      ['Courier assigned', 'out_for_delivery', 'carrier_map'],
      ['In transit', 'in_transit', 'carrier_map'],
      ['Delivery issue', 'failed_attempt', 'carrier_map'],
      ['Shipment accepted', 'accepted', 'carrier_map'],
      ['Shipment registered', 'registered', 'carrier_map'],
    ]);
  });

  it('reads the new attempt ParcelsApp relays at a Paack failed attempt’s instant as part of it', () => {
    const states = (reason: string) => [
      { date: '2026-07-02T13:29:03Z', status: 'We scheduled a new delivery attempt.', carrier: 0, location: 'ES' },
      { date: '2026-07-02T13:29:03Z', status: reason, carrier: 0, location: 'ES' },
      { date: '2026-07-02T09:19:34Z', status: 'Out for delivery', carrier: 0, location: 'ES' },
    ];
    const absent = parseParcelsAppResponse({ carriers: ['Paack'], states: states('Customer absent') }, number, identity(), 'Europe/Madrid');
    expect(absent.events?.map((scan) => [scan.description, scan.stage])).toEqual([
      ['Delivery issue (Customer absent)', 'failed_attempt'],
      ['Out for delivery', 'out_for_delivery'],
    ]);
    // Beside a scan of another stage, or at another instant, it stays.
    const other = parseParcelsAppResponse({ carriers: ['Paack'], states: states('Order details received') }, number, identity(), 'Europe/Madrid');
    expect(other.events?.map((scan) => [scan.description, scan.stage])).toContainEqual(['New delivery attempt scheduled', 'failed_attempt']);
  });

  it("stores ParcelsApp's English for Sending scans in the tracker's own wording", () => {
    const result = parseParcelsAppResponse({ carriers: ['Sending'], states: [
      { date: '2026-07-02T21:05:00Z', status: 'Out in national route', carrier: 0, location: 'Example Town' },
      { date: '2026-07-02T16:10:00Z', status: 'Reception in the delegation', carrier: 0, location: 'Example Town' },
    ] }, number, identity(), 'Europe/Madrid');
    expect(result.events?.map((scan) => [scan.description, scan.stage, scan.stage_source])).toEqual([
      ['Salida en ruta nacional', 'in_transit', 'carrier_map'],
      ['Mercancia recogida', 'accepted', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', discovered_carrier: 'sending' });
  });

  it('keeps the UTC instants ParcelsApp gives Vinted Go scans', () => {
    // Vinted Go's own instants have ParcelsApp's UTC digits, in the Netherlands
    // and Spain alike; read on its catalog clock they came out two hours early.
    const result = parseParcelsAppResponse({ carriers: ['VintedGO'], states: [
      { date: '2026-07-02T09:16:45Z', status: 'At sorting center in Example City, ES', carrier: 0, location: 'Example City, ES' },
      { date: '2026-07-01T19:09:46Z', status: 'At sorting center in Example Town, NL', carrier: 0, location: 'Example Town, NL' },
      { date: '2026-06-30T13:53:22Z', status: 'Shipment created', carrier: 0 },
    ] }, number, identity(), 'Europe/Paris');
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-07-02T09:16:45.000Z', '2026-07-01T19:09:46.000Z', '2026-06-30T13:53:22.000Z',
    ]);
  });

  it('keeps the UTC instants ParcelsApp gives Austrian Post scans', () => {
    // Austrian Post's own instants have ParcelsApp's UTC digits; read on the
    // Vienna clock they came out two hours early.
    const result = parseParcelsAppResponse({ carriers: ['Austria Post'], states: [
      { date: '2026-07-02T23:24:38Z', status: 'Item distributed', carrier: 0, location: 'Example Town, Austria' },
      { date: '2026-07-02T09:57:03Z', status: 'The sender has provided electronic shipment information', carrier: 0 },
    ] }, number, identity(), 'Europe/Vienna');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-07-02T23:24:38.000Z', '2026-07-02T09:57:03.000Z']);
  });

  it('keeps the UTC instants ParcelsApp gives Straightship scans', () => {
    // Straightship's page writes its clocks in UTC, and its rows have
    // ParcelsApp's digits; read on its Vancouver clock they came out seven
    // hours late, after the moment ParcelsApp returned them.
    const result = parseParcelsAppResponse({ carriers: ['Straightship'], states: [
      { date: '2026-10-19T02:51:27Z', status: 'Package is received at a Straightship station (Example City, ON)', carrier: 0, location: 'Example City, ON' },
      { date: '2026-10-09T03:26:10Z', status: 'Package information is created in the system', carrier: 0 },
    ] }, number, identity(), 'America/Toronto');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-10-19T02:51:27.000Z', '2026-10-09T03:26:10.000Z']);
  });

  it('keeps the UTC instants ParcelsApp gives PTT\'s scans', () => {
    // PTT's own clocks come three hours after ParcelsApp's digits, to the minute: read on
    // Istanbul's clock, each scan showed twice, three hours apart.
    const result = parseParcelsAppResponse({ carriers: ['Turkey Post'], states: [
      { date: '2026-06-10T09:01:00Z', status: 'PTT IN THE WORKPLACE', carrier: 0, location: 'EXAMPLE' },
      { date: '2026-06-10T07:43:00Z', status: 'UNDELIVERABLE, Address not found / Left a notice', carrier: 0, location: 'EXAMPLE' },
      { date: '2026-06-05T10:19:00Z', status: 'ACCEPTED', carrier: 0, location: 'EXAMPLE(TR)' },
    ] }, number, identity(), 'Europe/Istanbul');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-06-10T09:01:00.000Z', '2026-06-10T07:43:00.000Z', '2026-06-05T10:19:00.000Z']);
  });

  it('keeps the UTC instants ParcelsApp gives JCEX\'s scans', () => {
    // JCEX states its partner's rows in the US on +08:00, and they have ParcelsApp's digits to the
    // second: read on Beijing's clock, each came eight hours early.
    const result = parseParcelsAppResponse({ carriers: ['JCEX'], states: [
      { date: '2026-12-10T13:46:43Z', status: 'The courier has received this parcel', carrier: 0, location: 'NC, EXAMPLE' },
      { date: '2026-12-08T13:40:39Z', status: 'Processing at Facility', carrier: 0, location: 'NY, Example' },
    ] }, number, identity(), 'America/New_York');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-12-10T13:46:43.000Z', '2026-12-08T13:40:39.000Z']);
  });

  it('keeps the UTC instants ParcelsApp gives PostNL\'s scans in Britain', () => {
    // FIC lists the same scans two hours after ParcelsApp's digits, on Dutch summer
    // time; read on PostNL's Amsterdam clock they came out two hours early.
    const result = parseParcelsAppResponse({ carriers: ['PostNL'], states: [
      { date: '2026-10-22T01:23:00Z', status: 'The item is on transport to the country of destination', carrier: 0, location: 'United Kingdom' },
      { date: '2026-10-22T01:21:00Z', status: 'The item is received by PostNL', carrier: 0, location: 'United Kingdom' },
    ] }, number, identity(), 'Europe/Budapest');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-10-22T01:23:00.000Z', '2026-10-22T01:21:00.000Z']);
  });

  it('keeps the UTC instants ParcelsApp gives PostNL\'s customs stamps in the Netherlands', () => {
    // PostNL's own feed states these stamps in UTC and its other Dutch scans on Dutch time; read on Dutch
    // time the clearance came an hour before Cainiao's copy of it. The acceptance stays Dutch.
    const result = parseParcelsAppResponse({ carriers: ['PostNL'], states: [
      { date: '2026-03-05T10:15:42Z', status: 'Item is cleared by customs', carrier: 0, location: 'Netherlands' },
      { date: '2026-03-05T10:10:00Z', status: 'Consignment received at the PostNL Acceptance Centre', carrier: 0, location: 'Netherlands' },
      { date: '2026-03-03T09:31:18Z', status: 'Pre-declaration of the item has been received by customs', carrier: 0, location: 'Netherlands' },
    ] }, number, identity(), 'Europe/Amsterdam');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-03-05T10:15:42.000Z', '2026-03-05T09:10:00.000Z', '2026-03-03T09:31:18.000Z']);
  });

  it('reads PostNL\'s customs stamps that another carrier relays, or none, on their own clock', () => {
    // A Chinese line relayed PostNL's pre-declaration at its digits, to the minute: read on the line's Chinese clock
    // it came eight hours before PostNL's own stamp. The clearance is in UTC, and since August 2026 the receipt of the
    // pre-declaration and the duties' confirmation are on Dutch time, an hour ahead of it on one moment.
    // The pre-declaration is the item's data, as Spring GDS's own map reads it.
    for (const name of ['Wanb Express', 'Cainiao', undefined]) {
      const result = parseParcelsAppResponse({ carriers: name ? ['PostNL', name] : ['PostNL'], states: [
        { date: '2026-11-27T10:18:00Z', status: 'Duties and Taxes confirmed by customs', ...(name ? { carrier: 1 } : {}) },
        { date: '2026-11-27T09:17:00Z', status: 'Item is cleared by customs', ...(name ? { carrier: 1 } : {}) },
        { date: '2026-11-26T18:43:00Z', status: 'Pre-declaration of the item has been received by customs', ...(name ? { carrier: 1 } : {}) },
      ] }, number, identity(), 'Europe/Amsterdam');
      expect(result.events?.map((scan) => [scan.time, scan.stage]), name).toEqual([
        ['2026-11-27T09:18:00.000Z', 'in_transit'], ['2026-11-27T09:17:00.000Z', 'in_transit'], ['2026-11-26T17:43:00.000Z', 'registered']]);
    }
  });

  it('keeps the UTC instants of PostNL\'s acceptance and bagging stamps that keep their seconds', () => {
    // PostNL's own feed dates these stamps in UTC to the fraction of a second, and ParcelsApp keeps the seconds;
    // read on Dutch time they came an hour early. The sorting scan, dated to the minute, stays Dutch.
    // Cainiao's copy of the acceptance has its UTC digits too; its other scans keep their clock.
    const result = parseParcelsAppResponse({ carriers: ['PostNL - Netherlands Post', 'Cainiao'], states: [
      { date: '2026-03-06T07:46:00Z', status: 'The item is processed at the PostNL sorting center', carrier: 0, location: 'Netherlands' },
      { date: '2026-03-05T16:22:49Z', status: 'Item is nested to commercial bag', carrier: 0, location: 'Netherlands' },
      { date: '2026-03-05T16:22:40Z', status: 'Item is being processed', carrier: 0 },
      { date: '2026-03-05T07:53:24Z', status: 'Consignment received at the PostNL Acceptance Centre', carrier: 0, location: 'Netherlands' },
      { date: '2026-03-05T07:53:24Z', status: 'Arrive at transit country or facility', carrier: 1 },
      { date: '2026-03-04T17:24:16Z', status: 'Arrive at transit country or facility', carrier: 1 },
    ] }, number, identity(), 'Europe/Amsterdam');
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-03-06T06:46:00.000Z', '2026-03-05T16:22:49.000Z', '2026-03-05T16:22:40.000Z', '2026-03-05T07:53:24.000Z',
      '2026-03-05T07:53:24.000Z', '2026-03-04T16:24:16.000Z']);
  });

  it('keeps the UTC instants of PostNL\'s label and processing records that name no place', () => {
    // PostNL's own feed keeps these records on UTC; read on Dutch time, the label came an hour before PostNL's own
    // record of it. Its pre-advice, with no place either, is on Dutch time, and a record with a place keeps that place's clock.
    const result = parseParcelsAppResponse({ carriers: ['PostNL - Netherlands Post', 'Spring Global Mail'], states: [
      { date: '2026-03-06T09:15:00Z', status: 'The item is being processed', carrier: 0, location: 'Netherlands' },
      { date: '2026-03-05T17:55:00Z', status: 'The item is pre-advised to PostNL', carrier: 0 },
      { date: '2026-03-05T17:55:00Z', status: 'The item is pre-advised to PostNL', carrier: 1 },
      { date: '2026-03-04T15:20:00Z', status: 'The item is being processed', carrier: 0 },
      { date: '2026-03-01T11:51:00Z', status: 'The shipping label has been created', carrier: 0 },
      { date: '2026-03-01T11:51:00Z', status: 'The shipping label has been created', carrier: 1 },
    ] }, number, identity(), 'Europe/Amsterdam');
    expect(result.events?.map((scan) => [scan.time, scan.description])).toEqual([
      ['2026-03-06T08:15:00.000Z', 'The item is being processed'], ['2026-03-05T16:55:00.000Z', 'The item is pre-advised to PostNL'],
      ['2026-03-04T15:20:00.000Z', 'The item is being processed'], ['2026-03-01T11:51:00.000Z', 'The shipping label has been created']]);
  });

  it('places Muser\'s copies of the delivering network\'s scans in the US by their town, as Muser\'s tracker does', () => {
    // ParcelsApp keeps the town and ZIP Code after the wording, at the town's wall clock; read on Muser's Chinese
    // clock the delivery round went out at night. Muser's own scans in China keep its clock.
    const result = parseParcelsAppResponse({ carriers: ['Muser'], destinationCode: 'US', states: [
      { date: '2026-11-17T11:09:00Z', status: 'Out for Delivery     EXAMPLE CITY 10001', carrier: 0 },
      { date: '2026-11-10T11:52:48Z', status: 'Customs clearance completed', carrier: 0 },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events?.map((scan) => [scan.time, scan.description, scan.location, scan.time_zone, scan.time_zone_basis])).toEqual([
      ['2026-11-17T16:09:00.000Z', 'Out for Delivery', 'EXAMPLE CITY, NY, 10001', 'America/New_York', 'place'],
      ['2026-11-10T03:52:48.000Z', 'Customs clearance completed', undefined, 'Asia/Shanghai', 'carrier']]);
  });

  it('reads PostNL\'s scans in the destination country on that country\'s clock', () => {
    // PostNL's own feed dates its scans in Chile at the same digits on Chile's clock; read on
    // PostNL's Amsterdam clock they came out four hours early. Its own records, with no place, stay Dutch.
    const result = parseParcelsAppResponse({ carriers: ['PostNL - Netherlands Post'], states: [
      { date: '2026-11-06T01:36:00Z', status: 'The item is at customs', carrier: 0, location: 'Santiago, Chile' },
      { date: '2026-11-06T00:59:00Z', status: 'The item has been processed in the country of destination', carrier: 0, location: 'Santiago, Chile' },
      { date: '2026-10-26T08:16:00Z', status: 'The item is pre-advised to PostNL', carrier: 0 },
    ] }, number, identity(), 'Europe/Budapest');
    expect(result.events?.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis])).toEqual([
      ['2026-11-06T04:36:00.000Z', 'America/Santiago', 'place'], ['2026-11-06T03:59:00.000Z', 'America/Santiago', 'place'],
      ['2026-10-26T07:16:00.000Z', 'Europe/Amsterdam', 'carrier']]);
  });

  it('dates PostNL scans by the city in a multi-zone destination', () => {
    const read = (location: string) => parseParcelsAppResponse({ carriers: ['PostNL - Netherlands Post'], states: [
      { date: '2026-11-06T10:00:00Z', status: 'The item is at customs', carrier: 0, location },
    ] }, number, identity()).events?.[0];
    expect(read('Vladivostok, Russia')?.time).toBe('2026-11-06T00:00:00.000Z');
    expect(read('Manaus, Brazil')?.time).toBe('2026-11-06T14:00:00.000Z');
    expect(read('Russia')).toMatchObject({ local_time: expect.stringContaining('10:00:00') });
    expect(read('Russia')?.time).toBeUndefined();
  });

  it('reads iMile\'s scans on the destination\'s clock, wherever they happened', () => {
    // iMile's page writes every scan on the recipient country's clock and ParcelsApp has its
    // digits; read on iMile's catalog zone they came out two hours early in Italy, and nine
    // hours early in Colombia. A take-off ParcelsApp places at the departing airport abroad
    // is on the destination's clock too, and the zone routing passes, iMile's, plays no part.
    const parse = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['iMile'], destinationCode, states: [
      { date: '2026-09-24T17:14:34Z', status: '【Example center】Your order has been received.', carrier: 0, location: 'Example center' },
      { date: '2026-09-19T19:00:00Z', status: '【EXA】The flight has taken off.', carrier: 0, location: 'Example Intl (EXA), Miami, United States' },
      { date: '2026-09-17T19:16:16Z', status: 'Order submitted, pending to receive.', carrier: 0 },
    ] }, number, identity(), 'Asia/Dubai');
    expect(parse('IT').events?.map((scan) => scan.time)).toEqual(['2026-09-24T15:14:34.000Z', '2026-09-19T17:00:00.000Z', '2026-09-17T17:16:16.000Z']);
    expect(parse('CO').events?.map((scan) => scan.time)).toEqual(['2026-09-24T22:14:34.000Z', '2026-09-20T00:00:00.000Z', '2026-09-18T00:16:16.000Z']);
    // Australia's are on Sydney's clock, Queensland's included, as iMile's own lookup reads them.
    expect(parse('AU').events?.map((scan) => scan.time)).toEqual(['2026-09-24T07:14:34.000Z', '2026-09-19T09:00:00.000Z', '2026-09-17T09:16:16.000Z']);
    // A destination of several clocks leaves them wall clocks, as iMile's own lookup does.
    expect(parse('US').events?.map((scan) => [scan.time, scan.local_time])).toEqual([
      [undefined, '2026-09-24T17:14:34.000'], [undefined, '2026-09-19T19:00:00.000'], [undefined, '2026-09-17T19:16:16.000'],
    ]);
  });

  it("reads a Chinese forwarder's copies of iMile's scans abroad on Beijing's clock", () => {
    // Each copy reads seven hours ahead of iMile's own in Italy; on Italy's clock the round came after the lookup.
    const result = parseParcelsAppResponse({ carriers: ['iMile', 'iMile'], originCode: 'CN', destinationCode: 'IT', states: [
      { date: '2026-11-05T16:17:49Z', status: '【lat 01】shipment out for delivery', carrier: 0, location: 'LAT 01' },
      { date: '2026-11-05T09:17:49Z', status: 'Shipment is out for delivery', carrier: 1 },
      { date: '2026-11-03T07:51:38Z', status: '【example center】parcel shipped to【lat 01】', carrier: 0, location: 'Example center' },
      { date: '2026-11-03T04:55:33Z', status: '【example center】received', carrier: 0, location: 'Example center' },
      { date: '2026-11-02T21:55:33Z', status: 'Example center Your order has been received', carrier: 1, location: 'Example center' },
    ] }, number, identity(), null, Date.parse('2026-11-05T11:25:00Z'));
    expect(result.events?.map((scan) => [scan.time, scan.stage])).toEqual([
      ['2026-11-05T08:17:49.000Z', 'out_for_delivery'],
      ['2026-11-05T08:17:49.000Z', 'out_for_delivery'],
      ['2026-11-02T23:51:38.000Z', 'in_transit'],
      ['2026-11-02T20:55:33.000Z', 'in_transit'],
      ['2026-11-02T20:55:33.000Z', 'in_transit'],
    ]);
  });

  it("reads 4PX's copies of iMile's scans, and its hand-over to iMile, on Beijing's clock", () => {
    // 4PX's own feed dates these "+08:00", and they meet iMile's own scans to the second; borrowed
    // from 4PX's transit centre in Belgium, each came seven hours late.
    const result = parseParcelsAppResponse({ carriers: ['4PX Express', 'iMile'], destination: 'Italy', origin: 'China', states: [
      { date: '2026-11-03T01:51:38Z', status: '【example center】parcel shipped to【lat 01】', carrier: 0, location: 'Example center' },
      { date: '2026-11-02T22:55:33Z', status: '【example center】received', carrier: 0, location: 'Example center' },
      { date: '2026-11-02T15:55:33Z', status: 'Example center Your order has been received', carrier: 1, location: 'Example center' },
      { date: '2026-11-02T14:56:41Z', status: 'Shipment delivered to imile rdc or lastmile vendor', carrier: 0, location: 'Example hub' },
      { date: '2026-10-29T10:45:58Z', status: 'Arrive in transit center', carrier: 0, location: 'BE' },
    ] }, number, identity(), null, Date.parse('2026-11-05T11:25:00Z'));
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-11-02T17:51:38.000Z',
      '2026-11-02T14:55:33.000Z',
      '2026-11-02T14:55:33.000Z',
      '2026-11-02T06:56:41.000Z',
      '2026-10-29T09:45:58.000Z',
    ]);
  });

  it("reads MailAmericas's customs scans in the destination on that country's clock", () => {
    // MailAmericas's own reply dates the hand-over to the last mile 20:31-03:00 on a parcel for Argentina; ParcelsApp
    // gave the digits marked UTC, three hours early.
    const parse = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['MailAmericas'], originCode: 'CN', destinationCode, states: [
      { date: '2026-10-21T20:31:00Z', status: 'Customs at destination. Hand over to Last Mile Provider', carrier: 0 },
    ] }, number, identity(), null, Date.parse('2026-11-04T19:04:00Z'));
    expect(parse('AR').events?.[0]?.time).toBe('2026-10-21T23:31:00.000Z');
    expect(parse('CO').events?.[0]?.time).toBe('2026-10-22T01:31:00.000Z');
    // Mexico's states keep several clocks: the row reads as it did.
    const before = parse('MX').events?.[0];
    expect(before?.time ?? before?.local_time).toMatch(/^2026-10-21T20:31:00/);
  });

  it("reads JS Express's scans on their place's clock, China's at home only", () => {
    // JS Express's own feed gives these digits with the offset of each scan's place, and its
    // partners' scans abroad came out six hours early on China's clock.
    const result = parseParcelsAppResponse({ carriers: ['JS Express'], states: [
      { date: '2026-10-20T22:29:37Z', status: 'PROCESSED AT HUB', carrier: 0 },
      { date: '2026-10-18T14:47:08Z', status: 'Released From Import Customs', carrier: 0, location: 'Example Airport (EXB), New York, United States' },
      { date: '2026-10-16T11:22:00Z', status: 'COLLECTED FROM AIRPORT TERMINAL', carrier: 0, location: 'EXAMPLE TOWN' },
      { date: '2026-10-15T22:08:00Z', status: 'Item Flight landing', carrier: 0, location: 'Example Airport (EXA), Example Town, Netherlands' },
      { date: '2026-10-15T12:45:59Z', status: 'Item Flight departure', carrier: 0, location: 'China' },
      { date: '2026-10-15T10:35:00Z', status: 'UPLIFTED FROM TRANSSHIPMENT HUB', carrier: 0, location: 'HONG KONG' },
      { date: '2026-10-14T08:57:08Z', status: 'Item departed from origin.', carrier: 0, location: 'South China Transit Center' },
      { date: '2026-10-13T17:40:54Z', status: 'Item has been collected', carrier: 0, location: 'China' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(Object.fromEntries(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]))).toEqual({
      'PROCESSED AT HUB': 'local 2026-10-20T22:29:37.000',
      // A US state named for certain gives its clock.
      'Released From Import Customs': '2026-10-18T18:47:08.000Z',
      'COLLECTED FROM AIRPORT TERMINAL': 'local 2026-10-16T11:22:00.000',
      'Item Flight landing': '2026-10-15T20:08:00.000Z',
      // A flight's departure filed in China keeps its wall clock, as JS Express's own rows do.
      'Item Flight departure': 'local 2026-10-15T12:45:59.000',
      'UPLIFTED FROM TRANSSHIPMENT HUB': '2026-10-15T02:35:00.000Z',
      'Item departed from origin.': '2026-10-14T00:57:08.000Z',
      'Item has been collected': '2026-10-13T09:40:54.000Z',
    });
  });

  it("reads JS Express's destination courier's \"Data Received\" without a place on the destination's clock", () => {
    // JS Express's own feed states the destination's offset for it: borrowed from the sorting centre's scans beside it,
    // on Beijing's clock, it came seven hours early.
    const read = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['JS Express'], originCode: 'CN', destinationCode, states: [
      { date: '2026-12-09T20:00:56Z', status: 'Item inbound in sorting center.', carrier: 0, location: 'China, Transit Center' },
      { date: '2026-12-09T12:01:33Z', status: 'Data Received', carrier: 0 },
      { date: '2026-12-09T02:41:39Z', status: 'Item has been collected', carrier: 0, location: 'China, Transit Center' },
    ] }, number, identity(), 'Asia/Shanghai').events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]);
    expect(read('AT')).toEqual([['Item inbound in sorting center.', '2026-12-09T12:00:56.000Z'], ['Data Received', '2026-12-09T11:01:33.000Z'],
      ['Item has been collected', '2026-12-08T18:41:39.000Z']]);
    expect(read('GR')).toContainEqual(['Data Received', '2026-12-09T10:01:33.000Z']);
    // A destination of several clocks leaves its wall clock.
    expect(read('US')).toContainEqual(['Data Received', 'local 2026-12-09T12:01:33.000']);
  });

  it("dates J&T Express Germany's German rows in JS Express's feed an hour behind UTC, on Berlin's clock", () => {
    const record = 'Die Auftragsdaten für diese Sendung wurden elektronisch an J&T Express übermittelt';
    const round = 'Die Sendung von 【Sampletown】 in 【Exampledorf】 ist unterwegs zur Zustellung';
    const read = (carriers: string[]) => Object.fromEntries(parseParcelsAppResponse({ carriers, originCode: 'CN', destinationCode: 'DE', states: [
      { date: '2026-12-18T07:15:20Z', status: round, carrier: 0 },
      { date: '2026-12-09T13:17:45Z', status: record, carrier: 0 },
      { date: '2026-12-09T22:17:32Z', status: 'Item inbound in sorting center.', carrier: 0, location: 'China, Transit Center' },
    ] }, number, identity(), 'Asia/Shanghai').events!.map((scan) => [scan.description, [scan.time, scan.time_zone]]));
    // Thirteen seconds after the sorting centre's scan, as JS Express's own feed has it: on Beijing's clock it came nine hours before.
    for (const carriers of [['JS Express'], ['Cainiao', 'JS Express']]) {
      expect(read(carriers)).toMatchObject({ [record]: ['2026-12-09T14:17:45.000Z', 'Europe/Berlin'], [round]: ['2026-12-18T08:15:20.000Z', 'Europe/Berlin'],
        'Item inbound in sorting center.': ['2026-12-09T14:17:32.000Z', 'Asia/Shanghai'] });
    }
  });

  it("reads JS Express's copies of Emile's scans on Toronto's clock, whatever depot they name", () => {
    // Emile's feed states Toronto's offset for each scan: on Vancouver's clock, a round in Victoria came after the lookup.
    const result = parseParcelsAppResponse({ carriers: ['JS Express'], states: [
      { date: '2026-12-08T13:08:35Z', status: 'OUT FOR DELIVERY', carrier: 0, location: 'Victoria' },
      { date: '2026-12-08T13:08:10Z', status: 'OUTBOUND SCANNED', carrier: 0, location: 'Victoria' },
      { date: '2026-12-06T17:47:53Z', status: 'ARRIVE TRANSITHUB', carrier: 0, location: 'Vancouver' },
      { date: '2026-12-06T08:03:27Z', status: 'Released From Import Customs', carrier: 0, location: 'Example Town' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(Object.fromEntries(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]))).toEqual({
      'OUT FOR DELIVERY': '2026-12-08T18:08:35.000Z',
      'OUTBOUND SCANNED': '2026-12-08T18:08:10.000Z',
      'ARRIVE TRANSITHUB': '2026-12-06T22:47:53.000Z',
      // JS Express's own row at a bare town keeps its wall clock.
      'Released From Import Customs': 'local 2026-12-06T08:03:27.000',
    });
    // Without Emile's own steps, the same wording at a bare town keeps its wall clock.
    const other = parseParcelsAppResponse({ carriers: ['JS Express'], states: [
      { date: '2026-12-08T13:08:35Z', status: 'OUT FOR DELIVERY', carrier: 0, location: 'Victoria' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(other.events!.map((scan) => scan.time ?? `local ${scan.local_time}`)).toEqual(['local 2026-12-08T13:08:35.000']);
  });

  it("keeps Cainiao's destination rows on a JS Express parcel off JS Express's clock in a destination of several", () => {
    // JS Express's own feed has these scans at Toronto's instants: on China's clock, the parcel's routing zone, ParcelsApp's
    // copies came thirteen hours early, and on ParcelsApp's UTC label its last-mile scans five hours early.
    const result = parseParcelsAppResponse({ carriers: ['JS Express', 'Cainiao'], destinationCode: 'CA', states: [
      { date: '2026-12-11T17:22:25Z', status: 'Delivered', carrier: 1 },
      { date: '2026-12-11T00:12:47Z', status: 'Received by local delivery company', carrier: 1 },
      { date: '2026-12-09T11:04:06Z', status: 'Import clearance start', carrier: 1 },
      { date: '2026-12-08T20:18:00Z', status: 'Arrived at linehaul office', carrier: 1 },
      { date: '2026-12-05T14:58:49Z', status: 'Outbound in sorting center', carrier: 1 },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`, scan.time_zone ?? null])).toEqual([
      // A last-mile scan the destination does not place keeps its wall clock.
      ['Delivered', 'local 2026-12-11T17:22:25.000', null],
      ['Received by local delivery company', 'local 2026-12-11T00:12:47.000', null],
      ['Import clearance start', 'local 2026-12-09T11:04:06.000', null],
      ['Arrived at linehaul office', 'local 2026-12-08T20:18:00.000', null],
      // Cainiao's sorting in China stays on China's clock.
      ['Outbound in sorting center', '2026-12-05T06:58:49.000Z', 'Asia/Shanghai'],
    ]);
  });

  it("reads Cainiao's way to a pickup point on the destination's clock", () => {
    // AliExpress's own feed has both steps an hour before ParcelsApp's UTC label.
    const result = parseParcelsAppResponse({ carriers: ['Cainiao'], originCode: 'CN', destinationCode: 'DE', states: [
      { date: '2026-12-18T15:54:45Z', status: 'Awaiting for you to pick-up', carrier: 0, location: 'De, Example Town' },
      { date: '2026-12-18T07:37:05Z', status: 'Delivery in process，out of facility', carrier: 0, location: 'De, Example Town' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events!.map((scan) => [scan.time, scan.time_zone])).toEqual([
      ['2026-12-18T14:54:45.000Z', 'Europe/Berlin'], ['2026-12-18T06:37:05.000Z', 'Europe/Berlin']]);
  });

  it("reads Cainiao's copy of JS Express's feed as JS Express's rows, borrowing no neighbour's clock", () => {
    // JS Express's own feed states the destination courier's offset for these scans, and China's for its own step "Local
    // courier has received the parcel": borrowed from the airport scan before them, they came an hour late, and borrowed
    // from the warehouse in China, the courier's record of the order's data six hours early.
    const result = parseParcelsAppResponse({ carriers: ['JS Express', 'Cainiao'], originCode: 'CN', destinationCode: 'RO', states: [
      { date: '2026-11-17T15:03:27Z', status: 'Shipment arrived to sorting centre', carrier: 1 },
      { date: '2026-11-11T13:20:00Z', status: 'Arrived to hub', carrier: 1 },
      { date: '2026-11-09T02:05:00Z', status: 'Local courier has received the parcel', carrier: 1 },
      { date: '2026-11-06T18:45:00Z', status: 'Delivery to local courier', carrier: 1, location: 'Example Airport (EXA), Example Town, Netherlands' },
      { date: '2026-11-04T12:30:00Z', status: 'Item Flight departure', carrier: 1, location: 'China' },
      { date: '2026-11-03T08:12:50Z', status: 'Item departed from origin.', carrier: 1, location: 'South China Transit Center' },
      { date: '2026-11-02T16:40:05Z', status: 'Data Received', carrier: 1 },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(Object.fromEntries(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]))).toEqual({
      // Without a place, they keep their wall clock, as JS Express's own rows do under its name.
      'Shipment arrived to sorting centre': 'local 2026-11-17T15:03:27.000',
      'Arrived to hub': 'local 2026-11-11T13:20:00.000',
      'Local courier has received the parcel': 'local 2026-11-09T02:05:00.000',
      'Delivery to local courier': '2026-11-06T17:45:00.000Z',
      // A flight's departure filed in China keeps its wall clock, and JS Express's other rows there are on Beijing's.
      'Item Flight departure': 'local 2026-11-04T12:30:00.000',
      'Item departed from origin.': '2026-11-03T00:12:50.000Z',
      'Data Received': 'local 2026-11-02T16:40:05.000',
    });
  });

  it("reads the courier's rows Rincos relays from the US on their state's clock, and its forwarder's there on Seoul's", () => {
    const result = parseParcelsAppResponse({ carriers: ['Rincos'], originCode: 'KR', destinationCode: 'US', states: [
      { date: '2026-12-10T09:12:00Z', status: 'Arrived at GOFO Regional Hub', carrier: 0, location: 'Example Town, IL' },
      { date: '2026-12-09T15:20:00Z', status: 'Hand over to local carrier', carrier: 0, location: 'CHICAGO, ILLINOIS, US' },
      { date: '2026-12-09T11:05:00Z', status: 'Clearance processing - Import', carrier: 0, location: 'US' },
      { date: '2026-12-09T08:40:00Z', status: 'Collected at Cargo Terminal', carrier: 0, location: 'CHICAGO, ILLINOIS, US' },
      { date: '2026-12-09T07:39:00Z', status: 'Start Customs Clearence', carrier: 0, location: 'CHICAGO, ILLINOIS, US' },
      { date: '2026-12-09T07:10:00Z', status: 'International flight has arrived', carrier: 0, location: 'CHICAGO, ILLINOIS, US' },
      { date: '2026-12-08T13:00:00Z', status: 'Airline Departed', carrier: 0, location: 'INCHEON - KOREA, REPUBLIC OF' },
      { date: '2026-12-06T10:00:00Z', status: 'On Its Way to Rincos Sorting Center', carrier: 0 },
    ] }, number, identity(), 'Asia/Seoul');
    expect(Object.fromEntries(result.events!.map((scan) => [scan.description,
      [scan.time ?? `local ${scan.local_time}`, scan.time_zone ?? null, scan.time_zone_basis ?? null]]))).toEqual({
      // A town and its state's code, on a parcel bound for the US: the courier's.
      'Arrived at GOFO Regional Hub': ['2026-12-10T15:12:00.000Z', 'America/Chicago', 'place'],
      // The state written out before the country: the forwarder's, in Korean time.
      'Hand over to local carrier': ['2026-12-09T06:20:00.000Z', 'Asia/Seoul', 'carrier'],
      'Collected at Cargo Terminal': ['2026-12-08T23:40:00.000Z', 'Asia/Seoul', 'carrier'],
      'Start Customs Clearence': ['2026-12-08T22:39:00.000Z', 'Asia/Seoul', 'carrier'],
      'International flight has arrived': ['2026-12-08T22:10:00.000Z', 'Asia/Seoul', 'carrier'],
      // The US alone names none of its clocks: the row keeps its wall clock rather than Seoul's.
      'Clearance processing - Import': ['local 2026-12-09T11:05:00.000', null, null],
      // Its rows in Korea and with no place stay on Seoul's clock.
      'Airline Departed': ['2026-12-08T04:00:00.000Z', 'Asia/Seoul', 'carrier'],
      'On Its Way to Rincos Sorting Center': ['2026-12-06T01:00:00.000Z', 'Asia/Seoul', 'carrier'],
    });
  });

  it("reads Colis Privé's rows Rincos relays from France on Paris's clock, and Rincos's own on Seoul's", () => {
    const result = parseParcelsAppResponse({ carriers: ['Rincos'], originCode: 'KR', destinationCode: 'FR', states: [
      { date: '2026-12-10T10:06:00Z', status: 'Colis reçu par le distributeur', carrier: 0 },
      { date: '2026-12-10T02:59:00Z', status: 'Votre colis est arrivé sur notre agence régionale de distribution.', carrier: 0 },
      { date: '2026-12-06T17:01:33Z', status: 'Airline Departed', carrier: 0 },
    ] }, number, identity(), 'Asia/Seoul');
    expect(result.events!.map((scan) => [scan.time, scan.time_zone, scan.stage])).toEqual([
      ['2026-12-10T09:06:00.000Z', 'Europe/Paris', 'in_transit'],
      ['2026-12-10T01:59:00.000Z', 'Europe/Paris', 'in_transit'],
      ['2026-12-06T08:01:33.000Z', 'Asia/Seoul', 'in_transit'],
    ]);
  });

  it("keeps a US scan that names its state and no country off the origin's routing clock", () => {
    // A network ParcelsApp names outside the catalog, and GOFO's row with nothing to borrow, on a parcel from Korea.
    const result = parseParcelsAppResponse({ carriers: ['Example Forwarder', 'GOFO Express'], originCode: 'KR', destinationCode: 'US', states: [
      { date: '2026-12-10T09:12:00Z', status: 'Arrived at hub', carrier: 1, location: 'EXAMPLE CITY, ILLINOIS' },
      { date: '2026-12-09T15:20:00Z', status: 'Hand over to local carrier', carrier: 0, location: 'Example Town, NY' },
      { date: '2026-12-09T11:05:00Z', status: 'Clearance processing - Import', carrier: 0, location: 'EXAMPLE CITY, ILLINOIS' },
      { date: '2026-12-08T13:00:00Z', status: 'Airline Departed', carrier: 0, location: 'Incheon' },
    ] }, number, identity(), 'Asia/Seoul');
    expect(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`, scan.time_zone ?? null])).toEqual([
      // On Seoul's clock each came fourteen or fifteen hours early; they keep ParcelsApp's label or their wall clock.
      ['Arrived at hub', '2026-12-10T09:12:00.000Z', 'UTC'],
      ['Hand over to local carrier', 'local 2026-12-09T15:20:00.000', null],
      ['Clearance processing - Import', 'local 2026-12-09T11:05:00.000', null],
      ['Airline Departed', '2026-12-08T04:00:00.000Z', 'Asia/Seoul'],
    ]);
  });

  it("reads JS Express's rows by JS Express's map, a recorded gap as pending", () => {
    // Its partner's pickup at its hub and weighing there, which the shared rules leave unread.
    const result = parseParcelsAppResponse({ carriers: ['JS Express'], states: [
      { date: '2026-11-20T09:00:00Z', status: 'RECEIVED AT LOCAL DEPOT', carrier: 0 },
      { date: '2026-11-18T05:31:00Z', status: 'Operation center Weighing', carrier: 0 },
      { date: '2026-11-18T05:25:00Z', status: 'Quick Pickup', carrier: 0 },
      { date: '2026-11-17T17:09:00Z', status: 'Item has been collected', carrier: 0 },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events!.map((scan) => [scan.description, scan.stage, scan.stage_source])).toEqual([
      ['RECEIVED AT LOCAL DEPOT', 'pending', 'carrier_map'],
      ['Operation center Weighing', 'in_transit', 'carrier_map'],
      ['Quick Pickup', 'in_transit', 'carrier_map'],
      ['Item has been collected', 'accepted', 'carrier_map'],
    ]);
  });

  it("reads SXW Express's copies of Royal Mail's scans on the UK's clock, and its own rows on Beijing's", () => {
    // SXW gives the rows it copies abroad at their place's wall clock: on Beijing's, the acceptance came eight hours early.
    // A reply naming Monaco as the destination still leaves Royal Mail's mail centre in the UK.
    for (const destinationCode of ['GB', 'MC']) {
      const result = parseParcelsAppResponse({ carriers: ['SXW Express'], originCode: 'CN', destinationCode, states: [
        { date: '2026-11-18T21:19:35Z', status: 'Inward MC - Automation Acceptance', carrier: 0, location: 'Chelmsford MC' },
        { date: '2026-11-17T11:22:38Z', status: 'Departed from facility', carrier: 0, location: 'Exampletown, Example, GB' },
        { date: '2026-11-16T13:51:00Z', status: 'International flight has departed', carrier: 0 },
        { date: '2026-11-15T16:01:59Z', status: 'Arrived at the origin international hub', carrier: 0, location: 'Shenzhen, CN' },
      ] }, number, identity(), null, Date.parse('2026-11-20T00:00:00Z'));
      expect(result.events?.map((scan) => [scan.time, scan.time_zone]), destinationCode).toEqual([
        ['2026-11-18T21:19:35.000Z', 'Europe/London'], ['2026-11-17T11:22:38.000Z', 'Europe/London'],
        ['2026-11-16T05:51:00.000Z', 'Asia/Shanghai'], ['2026-11-15T08:01:59.000Z', 'Asia/Shanghai'],
      ]);
    }
  });

  it("reads YunExpress's unplaced scans on China's leg on China's clock over routing's zone for a parcel filed under another network", () => {
    // Filed under iMile, whose catalog clock is Dubai's, YunExpress's export clearance came four hours after its own row of it.
    const result = parseParcelsAppResponse({ carriers: ['YunExpress'], originCode: 'CN', destinationCode: 'DE', states: [
      { date: '2026-11-24T12:45:00Z', status: 'International flight has departed', carrier: 0 },
      { date: '2026-11-24T11:41:15Z', status: 'Clearance processing completed - Export', carrier: 0 },
      { date: '2026-11-21T21:36:45Z', status: 'Departed from sort facility', carrier: 0, location: 'Shenzhen Hub, China' },
      { date: '2026-11-19T11:46:33Z', status: 'Shipment information received', carrier: 0 },
    ] }, number, identity(), 'Asia/Dubai', Date.parse('2026-11-26T00:00:00Z'));
    expect(result.events?.map((scan) => [scan.time, scan.time_zone])).toEqual([
      ['2026-11-24T04:45:00.000Z', 'Asia/Shanghai'], ['2026-11-24T03:41:15.000Z', 'Asia/Shanghai'],
      ['2026-11-21T13:36:45.000Z', 'Asia/Shanghai'], ['2026-11-19T03:46:33.000Z', 'Asia/Shanghai'],
    ]);
  });

  it("reads YunExpress's unplaced rows up to the flight out on China's clock when nothing places them, and CTT's notices on a line's parcel on Portugal's", () => {
    // A line's parcel from China that CTT takes over: no YunExpress row has a place, and CTT's notices are its own.
    const states = [
      { date: '2026-11-20T23:59:59Z', status: 'Accepted. The shipment has been accepted.', carrier: 1 },
      { date: '2026-11-19T09:00:00Z', status: 'Delivered to local carrier', carrier: 0 },
      { date: '2026-11-18T07:00:00Z', status: 'International flight has arrived', carrier: 0 },
      { date: '2026-11-17T22:00:00Z', status: 'International flight has departed', carrier: 0 },
      { date: '2026-11-17T18:00:00Z', status: 'Arrived at the origin international airport', carrier: 0 },
      { date: '2026-11-16T15:00:00Z', status: 'Waiting for entry at CTT. The information about the shipment has been received.', carrier: 1, location: 'Madrid' },
      { date: '2026-11-16T14:30:00Z', status: 'Waiting for entry at CTT. The information about the shipment has been received.', carrier: 1 },
      { date: '2026-11-15T10:00:00Z', status: 'Shipment information received', carrier: 0 },
    ];
    const read = (value: string, originCode?: string) => parseParcelsAppResponse({ carriers: ['YunExpress', 'CTT Portugal'], originCode,
      destinationCode: 'PT', states }, value, identity(value), null, Date.parse('2026-11-22T00:00:00Z')).events?.map((scan) => [scan.time, scan.time_zone]);
    expect(read(number, 'CN')).toEqual([
      ['2026-11-20T23:59:59.000Z', 'Europe/Lisbon'], ['2026-11-19T09:00:00.000Z', 'UTC'], ['2026-11-18T07:00:00.000Z', 'UTC'],
      ['2026-11-17T14:00:00.000Z', 'Asia/Shanghai'], ['2026-11-17T10:00:00.000Z', 'Asia/Shanghai'],
      ['2026-11-16T14:30:00.000Z', 'Europe/Lisbon'], ['2026-11-16T14:00:00.000Z', 'Europe/Madrid'], ['2026-11-15T02:00:00.000Z', 'Asia/Shanghai'],
    ]);
    // With no origin named, YunExpress's rows keep the label.
    expect(read(number)?.find(([time]) => time?.startsWith('2026-11-17T22'))?.[1]).toBe('UTC');
    // On a postal item from China, CTT's rows before its office of exchange are the origin post's.
    expect(read('RR000000000CN', 'CN')?.find(([time]) => time?.startsWith('2026-11-16T06:30'))?.[1]).toBe('Asia/Shanghai');
  });

  it("reads HuaHan's relays of the delivering carrier's scans abroad on their place's clock, and its rows after the hand-off on the destination's", () => {
    // HuaHan relays them at each facility's wall clock; its own arrival at the destination airport is on Beijing's.
    const read = (destinationCode: string, states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['HuaHan Logistics'],
      originCode: 'CN', destinationCode, states }, number, identity(), null, Date.parse('2026-12-12T00:00:00Z')).events
      ?.map((event) => event.time ?? `local ${event.local_time}`);
    expect(read('HU', [
      { date: '2026-12-10T18:00:00Z', status: 'Shipped', carrier: 0 },
      { date: '2026-12-08T14:00:00Z', status: 'Has been given to local carrier', carrier: 0, location: 'NL' },
      { date: '2026-12-06T13:00:00Z', status: 'Arrived at destination airport', carrier: 0, location: 'NL' },
      { date: '2026-12-05T23:00:00Z', status: 'Departed from airport of Origin', carrier: 0, location: 'HK' },
      { date: '2026-11-30T09:00:00Z', status: 'Arrived at origin facility', carrier: 0, location: 'Example City, China' },
      { date: '2026-11-25T09:00:00Z', status: 'Shipment information received', carrier: 0 },
    ])).toEqual([
      '2026-12-10T17:00:00.000Z', '2026-12-08T13:00:00.000Z', '2026-12-06T05:00:00.000Z', '2026-12-05T15:00:00.000Z',
      '2026-11-30T01:00:00.000Z', '2026-11-25T01:00:00.000Z',
    ]);
    // The United States alone keeps several clocks: the wall clock stays.
    expect(read('US', [{ date: '2026-11-21T10:00:00Z', status: 'Parcel received by local Facility.', carrier: 0, location: 'US' }]))
      .toEqual(['local 2026-11-21T10:00:00.000']);
    // USPS's sentence states the facility's clock; HuaHan relays the row on Beijing's.
    expect(read('US', [{ date: '2026-12-05T00:48:00Z', status: 'Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE CITY OH '
      + 'DISTRIBUTION CENTER on December 4, 2026 at 11:48 am.', carrier: 0, location: 'EXAMPLE CITY OH DISTRIBUTION CENTER, US' }]))
      .toEqual(['2026-12-04T16:48:00.000Z']);
    // CTT Express's notice, relayed with no place, keeps Madrid's clock.
    expect(read('PT', [{ date: '2026-11-26T11:49:00Z', status: 'Pendiente de recepción en CTT Express', carrier: 0 }]))
      .toEqual(['2026-11-26T10:49:00.000Z']);
  });

  it("reads UBI Smart Parcel's relays of a partner's scans abroad on their place's clock, and its rows in China on Beijing's", () => {
    // UBI relays them at their place's wall clock: on Beijing's, Australia Post's scans in New South Wales came three hours late.
    const read = (destinationCode: string, states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['UBI Smart Parcel'],
      originCode: 'CN', destinationCode, states }, number, identity(), null, Date.parse('2026-12-12T00:00:00Z')).events?.map((event) => [event.time, event.time_zone]);
    expect(read('AU', [
      { date: '2026-12-10T05:00:00Z', status: 'SHIPPING INFORMATION APPROVED BY AUSTRALIA POST', carrier: 0, location: 'EXAMPLE SUBURB, NSW' },
      { date: '2026-12-09T21:00:00Z', status: 'ITEM DESPATCHED TO TRANSSHIPMENT HUB', carrier: 0, location: 'HONG KONG' },
      { date: '2026-12-09T20:30:00Z', status: 'PROCESSED AT ORIGIN HUB', carrier: 0, location: 'NGB' },
      { date: '2026-12-09T20:00:00Z', status: 'RECEIVED SHIPMENT', carrier: 0, location: 'Example City, China' },
      { date: '2026-12-09T08:00:00Z', status: 'SHIPPING INFORMATION RECEIVED', carrier: 0 },
    ])).toEqual([
      ['2026-12-09T18:00:00.000Z', 'Australia/Sydney'], ['2026-12-09T13:00:00.000Z', 'Asia/Shanghai'],
      ['2026-12-09T12:30:00.000Z', 'Asia/Shanghai'], ['2026-12-09T12:00:00.000Z', 'Asia/Shanghai'], ['2026-12-09T00:00:00.000Z', 'Asia/Shanghai'],
    ]);
    expect(read('NZ', [{ date: '2026-12-10T05:00:00Z', status: 'ARRIVED AT DESTINATION HUB', carrier: 0, location: 'Auckland, New Zealand' }]))
      .toEqual([['2026-12-09T16:00:00.000Z', 'Pacific/Auckland']]);
    // The United States alone keeps several clocks: the wall clock stays.
    expect(parseParcelsAppResponse({ carriers: ['UBI Smart Parcel'], originCode: 'CN', destinationCode: 'US', states: [
      { date: '2026-12-10T05:00:00Z', status: 'ARRIVED AT DESTINATION HUB', carrier: 0, location: 'United States' },
    ] }, number, identity(), null, Date.parse('2026-12-12T00:00:00Z')).events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-12-10T05:00:00.000']);
  });

  it("reads Cyprus Post's relays of a sending post's rows abroad on their place's clock, and its own on Nicosia's", () => {
    // On Nicosia's clock, the catalog's, an office of exchange's rows in Los Angeles came ten hours before Cyprus Post's own.
    expect(parseParcelsAppResponse({ carriers: ['Cyprus Post'], originCode: 'US', destinationCode: 'CY', states: [
      { date: '2026-12-15T08:14:00Z', status: 'Deliver item (Inb)', carrier: 0, location: 'EXAMPLE TOWN, Cyprus' },
      { date: '2026-11-25T11:33:00Z', status: 'Hold item at Post Office of Exchange (Inb)', carrier: 0, location: 'EXAMPLE O/E AIR, Cyprus' },
      { date: '2026-11-13T09:00:00Z', status: 'Insert item into bag (Otb)', carrier: 0, location: 'Netherlands (the), EXAMPLE OFFICE' },
      { date: '2026-11-12T02:59:00Z', status: 'Receive item at office of exchange (Otb)', carrier: 0, location: 'United States of America (the), ISC LOS ANGELES CA (USPS)' },
      { date: '2026-11-07T12:24:00Z', status: 'Receive item from customer (Otb)', carrier: 0, location: 'United States' },
    ] }, number, identity(), null, Date.parse('2026-12-16T00:00:00Z')).events?.map((event) => [event.time ?? event.local_time, event.time_zone]))
      .toEqual([
        ['2026-12-15T06:14:00.000Z', 'Asia/Nicosia'], ['2026-11-25T09:33:00.000Z', 'Asia/Nicosia'],
        ['2026-11-13T08:00:00.000Z', 'Europe/Amsterdam'], ['2026-11-12T10:59:00.000Z', 'America/Los_Angeles'],
        // The United States alone keeps several clocks: the wall clock stays.
        ['2026-11-07T12:24:00.000', undefined],
      ]);
  });

  it("reads Joom Logistics' relays of scans abroad on their place's clock, and its rows in China on Hong Kong's", () => {
    // Joom gives the scans it relays at their place's wall clock: on Hong Kong's, a clearance at Liège came seven hours
    // before YunExpress's own row of it, stated +01:00.
    const result = parseParcelsAppResponse({ carriers: ['Joom Logistics'], originCode: 'CN', destinationCode: 'DE', states: [
      { date: '2026-11-25T14:22:00Z', status: 'Start Customs Clearance', carrier: 0, location: 'Liege, Belgium' },
      { date: '2026-11-24T21:03:00Z', status: 'Package arrived by international flight', carrier: 0, location: 'LU, Luxembourg' },
      { date: '2026-11-24T12:45:00Z', status: 'Package departed on international flight', carrier: 0 },
      { date: '2026-11-21T19:40:00Z', status: 'Package arrived at sorting centre', carrier: 0, location: 'Shenzhen, China' },
    ] }, number, identity(), null, Date.parse('2026-11-26T00:00:00Z'));
    expect(result.events?.map((scan) => [scan.time, scan.time_zone])).toEqual([
      ['2026-11-25T13:22:00.000Z', 'Europe/Brussels'], ['2026-11-24T20:03:00.000Z', 'Europe/Luxembourg'],
      ['2026-11-24T04:45:00.000Z', 'Asia/Hong_Kong'], ['2026-11-21T11:40:00.000Z', 'Asia/Hong_Kong'],
    ]);
  });

  it("reads Juxi Express's copies of a local carrier's scans abroad on their place's clock, and its own rows on Beijing's", () => {
    // On Beijing's clock a British delivery office's rounds came at night, and a copy of USPS's
    // departure from Chicago before USPS's own acceptance there.
    const parse = (destination: string, states: unknown[]) => parseParcelsAppResponse({ carriers: ['Juxi Express'], destination, states },
      number, identity(), 'Asia/Shanghai').events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]);
    expect(parse('United Kingdom', [
      { date: '2026-11-08T07:27:13+00:00', status: 'SHIPMENT RECEIVED IN DEPOT', carrier: 0, location: 'GB NORTH WEST MIDLANDS MC' },
      { date: '2026-11-07T05:46:25+00:00', status: 'SHIPMENT RECEIVED', carrier: 0, location: 'GB HEATHROW INTERNATIONAL LC' },
      { date: '2026-11-06T10:09:28+00:00', status: 'Delivered to local carrier', carrier: 0, location: '' },
      { date: '2026-11-04T06:48:13+00:00', status: 'Customs clearance in progress', carrier: 0, location: 'Customs clearance in progress' },
      { date: '2026-10-30T15:16:55+00:00', status: 'Item inbound in sorting center.', carrier: 0, location: 'shanghai' },
    ])).toEqual([
      ['SHIPMENT RECEIVED IN DEPOT', '2026-11-08T07:27:13.000Z'],
      ['SHIPMENT RECEIVED', '2026-11-07T05:46:25.000Z'],
      ['Delivered to local carrier', '2026-11-06T02:09:28.000Z'],
      ['Customs clearance in progress', '2026-11-03T22:48:13.000Z'],
      ['Item inbound in sorting center.', '2026-10-30T07:16:55.000Z'],
    ]);
    expect(parse('Canada', [
      { date: '2026-11-09T19:26:05+00:00', status: 'Customs Clearance Completed', carrier: 0, location: 'KENNEDY CA' },
      { date: '2026-11-09T14:26:00+00:00', status: 'Item was released by Customs', carrier: 0, location: 'MISSISSAUGA,ON' },
      { date: '2026-11-05T10:00:00+00:00', status: 'In transit', carrier: 0, location: 'US' },
    ])).toEqual([
      // The customs row at Kennedy, on the line to Canada, is on UTC.
      ['Customs Clearance Completed', '2026-11-09T19:26:05.000Z'],
      ['Item was released by Customs', '2026-11-09T19:26:00.000Z'],
      // The United States alone keeps several clocks: the wall clock stays.
      ['In transit', 'local 2026-11-05T10:00:00.000'],
    ]);
  });

  it("reads SFC's rows from the destination on the destination's clock, and its own in China on Beijing's", () => {
    // On Beijing's clock a Mexican courier's scans came fourteen hours before that courier's own rows of them.
    const parse = (destination: string, states: unknown[]) => parseParcelsAppResponse({ carriers: ['SFC'], destination, states },
      number, identity(), 'Asia/Shanghai').events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]);
    const states = [
      { date: '2026-03-12T08:32:47+00:00', status: 'Item out for delivery(El mensajero de la ruta va a entregar)', carrier: 0, location: 'SMP-Sampletown.SMP' },
      { date: '2026-03-10T14:40:15+00:00', status: 'Local courier warehouse, received and ready for processing', carrier: 0, location: 'SM-SMP.SMP' },
      { date: '2026-03-08T11:46:00+00:00', status: 'Arrived at airport', carrier: 0, location: '' },
      { date: '2026-03-08T11:35:00+00:00', status: 'Start import Customs clearance', carrier: 0, location: '' },
      { date: '2026-03-08T04:24:00+00:00', status: 'Flight departure from international airport to abroad', carrier: 0, location: 'China' },
      { date: '2026-03-05T18:00:00+00:00', status: 'In transit to the international airport to abroad', carrier: 0, location: '' },
      { date: '2026-03-04T21:38:00+00:00', status: 'Departured from SFC warehouse', carrier: 0, location: 'Dongguan' },
      { date: '2026-03-04T18:11:00+00:00', status: 'SFC driver pick-up', carrier: 0, location: 'China.Shenzhen' },
    ];
    // Mexico keeps several clocks, and SFC names the courier's depots by codes: the wall clock stays.
    expect(parse('Mexico', states)).toEqual([
      ['Item out for delivery(El mensajero de la ruta va a entregar)', 'local 2026-03-12T08:32:47.000'],
      ['Local courier warehouse, received and ready for processing', 'local 2026-03-10T14:40:15.000'],
      ['Arrived at airport', 'local 2026-03-08T11:46:00.000'],
      ['Start import Customs clearance', 'local 2026-03-08T11:35:00.000'],
      ['Flight departure from international airport to abroad', '2026-03-07T20:24:00.000Z'],
      ['In transit to the international airport to abroad', '2026-03-05T10:00:00.000Z'],
      ['Departured from SFC warehouse', '2026-03-04T13:38:00.000Z'],
      ['SFC driver pick-up', '2026-03-04T10:11:00.000Z'],
    ]);
    // A destination of one clock dates them; a row nothing puts on either side keeps its wall clock.
    expect(parse('Peru', states).slice(0, 4)).toEqual([
      ['Item out for delivery(El mensajero de la ruta va a entregar)', '2026-03-12T13:32:47.000Z'],
      ['Local courier warehouse, received and ready for processing', '2026-03-10T19:40:15.000Z'],
      ['Start import Customs clearance', '2026-03-08T16:35:00.000Z'],
      ['Arrived at airport', 'local 2026-03-08T11:46:00.000'],
    ]);
  });

  it("reads ECMS's scans on their facility's clock, Japan's at Narita", () => {
    // ECMS's own tracker gives these digits "+09:00" at Narita; China's clock put them an hour late.
    const result = parseParcelsAppResponse({ carriers: ['ECMS Express'], destinationCode: 'US', states: [
      { date: '2026-07-26T09:07:00Z', status: 'Shipment arrived at destination facility.', carrier: 0,
        location: 'Example International Airport, United States' },
      { date: '2026-07-24T17:05:16Z', status: 'Flight departure', carrier: 0, location: 'Example Town' },
      { date: '2026-07-23T14:14:23Z', status: 'Shipment departed from origin facility.', carrier: 0,
        location: 'Narita International Airport, Example Town, Japan' },
      { date: '2026-07-20T10:02:29Z', status: 'Shipment arrived at origin facility.', carrier: 0, location: 'Example Town, China' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(Object.fromEntries(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`]))).toEqual({
      // The United States keep several clocks, and a town alone names none.
      'Shipment arrived at destination facility.': 'local 2026-07-26T09:07:00.000',
      'Flight departure': 'local 2026-07-24T17:05:16.000',
      'Shipment departed from origin facility.': '2026-07-23T05:14:23.000Z',
      'Shipment arrived at origin facility.': '2026-07-20T02:02:29.000Z',
    });
  });

  it("reads 360Lion's scans on their place's clock, by country or airport code", () => {
    // 360Lion's own tracker gives these digits "-3" in Argentina and at Ezeiza, and "+8" at Pudong;
    // China's clock put the Argentine ones eleven hours early.
    const result = parseParcelsAppResponse({ carriers: ['360Lion'], originCode: 'CN', destinationCode: 'AR', states: [
      { date: '2026-11-14T11:30:24Z', status: 'Arribado DC(El paquete ha llegado a la estación.)', carrier: 0, location: 'AR' },
      { date: '2026-11-12T17:19:00Z', status: 'Handover to LM', carrier: 0, location: 'AR' },
      { date: '2026-11-09T22:06:00Z', status: 'Arrived at airport', carrier: 0, location: 'EZE' },
      { date: '2026-11-01T03:05:00Z', status: 'Departed from airport', carrier: 0, location: 'PVG' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events!.map((scan) => [scan.description, scan.time])).toEqual([
      ['Arribado DC(El paquete ha llegado a la estación.)', '2026-11-14T14:30:24.000Z'],
      ['Handover to LM', '2026-11-12T20:19:00.000Z'],
      ['Arrived at airport', '2026-11-10T01:06:00.000Z'],
      ['Departed from airport', '2026-10-31T19:05:00.000Z'],
    ]);
  });

  it("reads Suhu's scans on their place's clock, by country or airport code", () => {
    // Suhu's own tracker gives these digits at Amsterdam; China's clock put them seven hours early. A scan without
    // a place keeps its wall clock, which the scans beside it date.
    const result = parseParcelsAppResponse({ carriers: ['Suhu'], originCode: 'CN', destinationCode: 'DE', states: [
      { date: '2026-11-14T21:22:35Z', status: 'PROCESSED AT HUB', carrier: 0 },
      { date: '2026-11-14T14:59:00Z', status: 'Delivery to local courier', carrier: 0, location: 'AMS' },
      { date: '2026-11-11T12:18:51Z', status: 'Shipment data received.', carrier: 0, location: 'CN' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`])).toEqual([
      ['PROCESSED AT HUB', 'local 2026-11-14T21:22:35.000'],
      ['Delivery to local courier', '2026-11-14T13:59:00.000Z'],
      ['Shipment data received.', '2026-11-11T04:18:51.000Z'],
    ]);
    expect(dateLocalClocks('suhu', result, Date.parse('2026-11-16T00:00:00Z')).events!.map((scan) => scan.time)).toEqual([
      '2026-11-14T21:22:35+01:00', '2026-11-14T13:59:00.000Z', '2026-11-11T04:18:51.000Z',
    ]);
  });

  it("reads Anjun's scans in China on Beijing's clock and keeps the wall clock of those in Brazil", () => {
    // Anjun's own tracker gives the Brazilian scan these digits, which the host dates on its state's
    // clock; read on Beijing's, ParcelsApp's copy came twelve hours before Anjun's own row.
    const result = parseParcelsAppResponse({ carriers: ['Anjun'], originCode: 'CN', destinationCode: 'BR', states: [
      { date: '2026-11-14T13:26:19Z', status: 'O pacote chegou ao centro de trânsito', carrier: 0, location: 'EXAMPLE TOWN / MT' },
      { date: '2026-11-01T03:05:00Z', status: 'Departed from airport', carrier: 0, location: 'Shenzhen' },
    ] }, number, identity(), 'Asia/Shanghai');
    expect(result.events!.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`])).toEqual([
      ['O pacote chegou ao centro de trânsito', 'local 2026-11-14T13:26:19.000'],
      ['Departed from airport', '2026-10-31T19:05:00.000Z'],
    ]);
  });

  it("reads KTD's scans on their place's clock, so its copies of SwiftX's hub scans stay one with them", () => {
    // Live shape: KTD files SwiftX's scan at SwiftX's digits, and its flight's take-off and
    // landing on their own places' clocks. On China's clock the flight took 75 minutes.
    const result = parseParcelsAppResponse({ carriers: ['KTD', 'SwiftX'], originCode: 'CN', destinationCode: 'US', states: [
      { date: '2026-10-27T03:10:56Z', status: 'Arrived at Origin Hub', carrier: 1, location: 'US, EXAMPLE TOWN, ORD HUB' },
      { date: '2026-10-27T03:10:56Z', status: 'Arrived at Origin Hub', carrier: 0, location: 'EXAMPLE TOWN, Illinois, United States' },
      { date: '2026-10-17T03:30:00Z', status: 'Arrived at the airport', carrier: 0, location: 'Chicago' },
      { date: '2026-10-17T02:15:00Z', status: 'Take off', carrier: 0, location: 'Shanghai' },
    ] }, number, identity(), 'UTC');
    expect(result.events?.map((scan) => [scan.description, scan.time ?? `local ${scan.local_time}`])).toEqual([
      // SwiftX's ORD hub and the state KTD names both give Central time.
      ['Arrived at Origin Hub', '2026-10-27T08:10:56.000Z'],
      // A town alone keeps its wall clock for the places step.
      ['Arrived at the airport', 'local 2026-10-17T03:30:00.000'],
      ['Take off', '2026-10-16T18:15:00.000Z'],
    ]);
  });

  it("reads WINIT's copies of USPS's scans at a US town, state and ZIP code on that place's clock", () => {
    // Live shape: WINIT relays USPS's scans at USPS's wall clock, with seconds and the place written
    // without a space. On WINIT's Chinese clock each came 13 hours before USPS's own row of it.
    const result = parseParcelsAppResponse({ carriers: ['USPS', 'Winit'], destinationCode: 'US', states: [
      { date: '2026-11-28T02:14:51Z', status: 'Departed Shipping Partner Facility', carrier: 1, location: 'EXAMPLE TOWN,NY 10001' },
      { date: '2026-11-27T22:44:51Z', status: 'Picked up by Shipping Partner', carrier: 1, location: 'EXAMPLE TOWN,NY 10001' },
      { date: '2026-11-25T09:30:00Z', status: 'Departed from warehouse', carrier: 1, location: 'Shenzhen' },
    ] }, number, identity(), 'UTC');
    expect(result.events?.map((scan) => [scan.description, scan.time, scan.time_zone])).toEqual([
      ['Departed Shipping Partner Facility', '2026-11-28T07:14:51.000Z', 'America/New_York'],
      ['Picked up by Shipping Partner', '2026-11-28T03:44:51.000Z', 'America/New_York'],
      // Its own rows in China keep its clock.
      ['Departed from warehouse', '2026-11-25T01:30:00.000Z', 'Asia/Shanghai'],
    ]);
  });

  it('reads Asendia scans filed under another name in their place\'s clock, not as UTC', () => {
    // Live shape (2026-09-30): an eBay shipment whose Asendia scans ParcelsApp
    // files under "EasyShip", on local clocks. Ship24's instants agree.
    const result = parseParcelsAppResponse({
      carriers: ['Asendia United States', 'EasyShip'],
      states: [
        { date: '2026-03-20T06:40:00Z', status: 'Arrived at delivery centre', carrier: 1, location: 'Japan, Japan' },
        { date: '2026-03-12T05:20:00Z', status: 'Departure transit facility', carrier: 1, location: 'Switzerland, Switzerland' },
        { date: '2026-03-05T18:45:10Z', status: 'Dispatched by Asendia', carrier: 1, location: 'United States, United States' },
        { date: '2026-03-04T22:30:00Z', status: 'Check-in Asendia facility', carrier: 1, location: 'EXAMPLE CITY, IL, United States' },
      ],
    }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-03-19T21:40:00.000Z', // 06:40 in Tokyo
      '2026-03-12T04:20:00.000Z', // 05:20 in Zurich
      '2026-03-06T00:45:10.000Z', // the US alone: Illinois's clock, from the scan before it
      '2026-03-05T04:30:00.000Z', // 22:30 in Illinois
    ]);
  });

  it('tells a state or province from the country its code also names by the town', () => {
    // UPS writes US scans as "City, IL" and German ones as "City, DE": only the town tells.
    const times = (carriers: string[], states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers, states }, number, identity()).events?.map((scan) => scan.time);
    const scan = (date: string, location: string) => ({ date, status: 'In transit', carrier: 0, location });
    expect(times(['UPS'], [
      scan('2026-07-02T09:00:00Z', 'Wilmington, DE'),
      scan('2026-07-02T14:05:00Z', 'Example Hub, DE'),
      scan('2026-07-01T22:10:00Z', 'Hodgkins, IL'),
      scan('2026-07-01T08:00:00Z', 'Tel Aviv, IL'),
      scan('2026-06-30T06:00:00Z', 'Indianapolis, IN'),
      scan('2026-06-30T02:00:00Z', 'Salem, IN'),
    ])).toEqual([
      '2026-07-02T13:00:00.000Z', // Delaware
      '2026-07-02T12:05:00.000Z', // no Delaware town: Germany
      '2026-07-02T03:10:00.000Z', // Illinois
      '2026-07-01T05:00:00.000Z', // Israel
      '2026-06-30T10:00:00.000Z', // Indiana
      '2026-06-29T20:30:00.000Z', // India's Salem is far bigger than Indiana's
    ]);
    // Canada's provinces, NL and SK included; "Mississauga, ON, CA" is not California.
    expect(times(['FedEx'], [
      scan('2026-07-02T14:05:00Z', 'Mississauga, ON, CA'),
      scan('2026-07-02T09:00:00Z', 'Regina, SK'),
      scan('2026-07-01T09:00:00Z', 'Example City, BC V6B 1A1'),
      scan('2026-07-01T08:00:00Z', "St. John's, NL"),
      scan('2026-06-30T08:00:00Z', 'Eindhoven, NL'),
      scan('2026-06-30T07:00:00Z', 'Bratislava, SK'),
    ])).toEqual([
      '2026-07-02T18:05:00.000Z', // Ontario
      '2026-07-02T15:00:00.000Z', // Saskatchewan, no summer time
      '2026-07-01T16:00:00.000Z', // British Columbia
      '2026-07-01T10:30:00.000Z', // Newfoundland
      '2026-06-30T06:00:00.000Z', // the Netherlands
      '2026-06-30T05:00:00.000Z', // Slovakia
    ]);
    // FedEx's country code before the postcode, after a town and its region;
    // with two parts, a state and its ZIP code.
    expect(times(['FedEx'], [
      scan('2026-07-03T15:11:00Z', 'EXAMPLE TOWN, RR, IT 12345'),
      scan('2026-07-02T21:52:00Z', 'EXAMPLE TOWN, GL, NL 1234'),
      scan('2026-07-02T16:05:00Z', 'EXAMPLE TOWN, NW, DE 12345'),
      scan('2026-07-02T09:00:00Z', 'MISSISSAUGA, ON, CA L5T 2V1'),
      scan('2026-07-01T09:00:00Z', 'MEMPHIS, TN, US 38118'),
      scan('2026-07-01T06:00:00Z', 'INDIANAPOLIS, IN 46241'),
    ])).toEqual([
      '2026-07-03T13:11:00.000Z', // Italy
      '2026-07-02T19:52:00.000Z', // the Netherlands
      '2026-07-02T14:05:00.000Z', // Germany, not Delaware, in a reply that is in North America
      '2026-07-02T13:00:00.000Z', // Ontario
      '2026-07-01T14:00:00.000Z', // Tennessee
      '2026-07-01T10:00:00.000Z', // Indiana
    ]);
    // A French département by its number, as FedEx's own page dates the scan on Paris's clock.
    expect(times(['FedEx'], [
      scan('2026-11-07T04:29:00Z', 'EXAMPLE TOWN, 69, FR 12345'),
      scan('2026-11-06T22:06:00Z', 'EXAMPLE HUB, 77, FR 12345'),
      scan('2026-11-06T07:13:00Z', 'EXAMPLE CITY, GL, NL 1234'),
    ])).toEqual(['2026-11-07T03:29:00.000Z', '2026-11-06T21:06:00.000Z', '2026-11-06T06:13:00.000Z']);
    // A location that names no place leaves the reply in North America.
    expect(times(['UNI Express'], [scan('2026-11-11T20:34:39Z', 'Example Town IL'), scan('2026-11-06T16:50:03Z', 'UNI DATA CENTER')]))
      .toEqual(['2026-11-12T02:34:39.000Z', '2026-11-06T16:50:03.000Z']);
  });

  it('reads the US scans of carriers that relay local clocks in their state\'s zone', () => {
    // Live shapes (2026-09-30): UPS's own instants, FedEx's own page and
    // UniUni's own feed agree with these readings.
    const times = (carriers: string[], states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers, states }, number, identity()).events?.map((scan) => scan.time);
    const scan = (date: string, location: string, status = 'In transit', carrier = 0) => ({ date, status, carrier, location });
    expect(times(['UPS'], [
      scan('2026-07-02T14:05:00Z', 'Example City, CA, US'),
      scan('2026-07-01T09:30:00Z', 'Example City, NY 10001'),
      scan('2026-06-30T20:15:00Z', 'Example City, GA'),
      scan('2026-06-29T08:00:00Z', 'Example City, DE'),
      scan('2026-01-15T09:30:00Z', 'Example City, NY'),
    ])).toEqual([
      '2026-07-02T21:05:00.000Z', // Pacific
      '2026-07-01T13:30:00.000Z', // Eastern
      '2026-07-01T00:15:00.000Z', // Georgia, as the reply is in the US
      '2026-06-29T06:00:00.000Z', // DE names Germany first, as UPS writes it for German scans
      '2026-01-15T14:30:00.000Z', // Eastern, in winter
    ]);
    // Every located scan in a US state places the reply in the US; one abroad does not.
    expect(times(['FedEx'], [scan('2026-09-08T10:09:00Z', 'Example City, KY'), scan('2026-09-07T23:37:00Z', 'Example City, TN')]))
      .toEqual(['2026-09-08T14:09:00.000Z', '2026-09-08T04:37:00.000Z']);
    expect(times(['FedEx'], [scan('2026-09-08T10:09:00Z', 'Example City, GA'), scan('2026-09-07T08:00:00Z', 'Example Hub, France')]))
      .toEqual(['2026-09-08T10:09:00.000Z', '2026-09-07T06:00:00.000Z']);
    // DHL eCommerce's Webtrack names these clocks (2026-10-11): CT, ET, PT, and BST in the UK.
    expect(times(['DHL eCommerce'], [
      scan('2026-10-10T09:57:00Z', 'HEATHROW, GB'),
      scan('2026-10-06T15:35:58Z', 'Example City, IL, US'),
      scan('2026-10-02T14:56:49Z', 'Example City, KY, US'),
      scan('2026-06-04T12:13:00Z', 'Example City, OR, US'),
    ])).toEqual(['2026-10-10T08:57:00.000Z', '2026-10-06T20:35:58.000Z', '2026-10-02T18:56:49.000Z', '2026-06-04T19:13:00.000Z']);
    // OnTrac's dates are already UTC.
    expect(times(['OnTrac'], [scan('2026-09-25T21:49:19Z', 'EXAMPLE CITY, CA, 92000'), scan('2026-09-24T02:25:10Z', 'EXAMPLE CITY, NY, 10001')]))
      .toEqual(['2026-09-25T21:49:19.000Z', '2026-09-24T02:25:10.000Z']);
    // UniUni writes "City ST"; a copy of the same scan from another carrier, in its own words, moves with it.
    expect(parseParcelsAppResponse({ carriers: ['UNI Express', 'Cainiao'], states: [
      scan('2026-09-05T15:10:54Z', 'Example Township PA', 'Delivered. (Recipient\'s front door)'),
      scan('2026-09-05T15:10:54Z', '', 'Package delivered,front door/porch', 1),
      scan('2026-09-04T21:31:33Z', 'Example City NY', 'Gateway transit out'),
    ] }, number, identity()).events?.map((event) => [event.time, event.description])).toEqual([
      ['2026-09-05T19:10:54.000Z', 'Delivered. (Recipient\'s front door)'],
      ['2026-09-05T01:31:33.000Z', 'Gateway transit out'],
    ]);
  });

  it('lends a scan placed only in the US or Canada the clock of its network\'s nearest scan a state places', () => {
    const times = (carriers: string[], states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers, states }, number, identity()).events?.map((scan) => scan.time);
    const scan = (date: string, location: string, status = 'In transit', carrier = 0) => ({ date, status, carrier, location });
    // Live shape (2026-10-11): FedEx's own page dates the first scan, under the
    // shipper's ZIP code, on the clock of the pickup's state.
    expect(times(['FedEx'], [
      scan('2026-10-07T12:17:00Z', 'Example City, TN, US 12345', 'Delivered'),
      scan('2026-10-06T15:44:00Z', 'EXAMPLE CITY, TN, US 12345', 'Picked up'),
      scan('2026-10-06T10:43:00Z', 'US 12345', 'Shipment information sent to FedEx'),
    ])).toEqual(['2026-10-07T17:17:00.000Z', '2026-10-06T20:44:00.000Z', '2026-10-06T15:43:00.000Z']);
    // The scan just before it by wall clock, in the country the location names.
    expect(times(['UPS'], [
      scan('2026-07-02T09:00:00Z', 'United States'),
      scan('2026-07-01T22:10:00Z', 'Example City, CA, US'),
      scan('2026-07-01T08:00:00Z', 'Canada'),
      scan('2026-06-30T14:05:00Z', 'Example City, ON, CA'),
    ])).toEqual(['2026-07-02T16:00:00.000Z', '2026-07-02T05:10:00.000Z', '2026-07-01T12:00:00.000Z', '2026-06-30T18:05:00.000Z']);
    // No scan of its network in that country, or only another network's: as labeled, except UPS's and
    // FedEx's, which are wall times then (below).
    expect(times(['DHL eCommerce'], [scan('2026-07-02T09:00:00Z', 'US 12345'), scan('2026-07-01T14:05:00Z', 'Example City, ON, CA')]))
      .toEqual(['2026-07-02T09:00:00.000Z', '2026-07-01T18:05:00.000Z']);
    expect(times(['DHL eCommerce', 'UPS'], [scan('2026-07-02T09:00:00Z', 'US 12345'), scan('2026-07-01T22:10:00Z', 'Example City, NY', 'In transit', 1)]))
      .toEqual(['2026-07-02T09:00:00.000Z', '2026-07-02T02:10:00.000Z']);
    expect(times(['FedEx'], [scan('2026-07-02T09:00:00Z', 'US 12345'), scan('2026-07-01T14:05:00Z', 'Example City, ON, CA')]))
      .toEqual(['2026-07-01T18:05:00.000Z']);
  });

  it('leaves a UPS or FedEx scan with no location that nothing places a wall time, not the label\'s instant', () => {
    const parse = (carriers: string[], states: Record<string, unknown>[], timezone: string | null = null) =>
      parseParcelsAppResponse({ carriers, states }, number, identity(), timezone);
    const scan = (date: string, location: string, status = 'In transit', carrier = 0) => ({ date, status, carrier, location });
    // Live shape: UPS's own tracker dates its customs scan at the clearing
    // agency on the destination's clock; read as labeled, it came 11 hours after it.
    const ups = [
      scan('2026-10-17T23:41:00Z', '', 'The package is at the clearing agency awaiting final release.'),
      scan('2026-10-17T07:15:00Z', 'Example City, HI, US', 'Arrived at Facility'),
      scan('2026-10-16T22:30:00Z', 'Example City, KY, US', 'Arrived at Facility'),
    ];
    const read = parse(['UPS'], ups);
    expect(read.events?.map((event) => event.time)).toEqual(['2026-10-17T17:15:00.000Z', '2026-10-17T02:30:00.000Z']);
    expect(read.undated_event_count).toBe(1);
    expect(read.current_stage).not.toBe('customs');
    // Routing's zone still dates it, as it dates any scan nothing places.
    expect(parse(['UPS'], ups, 'Australia/Sydney').events?.map((event) => event.time))
      .toEqual(['2026-10-17T17:15:00.000Z', '2026-10-17T12:41:00.000Z', '2026-10-17T02:30:00.000Z']);
    // FedEx's own page dates "Order Created" on a local clock, not always the pickup's.
    const fedex = parse(['FedEx'], [scan('2026-07-02T09:00:00Z', 'Example City, NY'), scan('2026-07-01T21:40:00Z', '', 'Order Created')]);
    expect(fedex.events?.map((event) => event.time)).toEqual(['2026-07-02T13:00:00.000Z']);
    expect(fedex.undated_event_count).toBe(1);
    // Live shape: ParcelsApp places FedEx's "Order Created" at "US" alone, on the shipper's clock under
    // its UTC label (Central time on one parcel, Eastern on another); read as labeled, it came hours early.
    const created = parse(['FedEx'], [scan('2026-07-02T09:00:00Z', 'Example City, ON, CA'), scan('2026-07-01T13:06:00Z', 'US', 'Order Created')]);
    expect(created.events?.map((event) => event.time)).toEqual(['2026-07-02T13:00:00.000Z']);
    expect(created.undated_event_count).toBe(1);
    expect(() => parse(['FedEx'], [scan('2026-07-01T13:06:00Z', 'US', 'Order Created')])).toThrow('No usable tracking events');
    // Another carrier's scan with no location keeps its label.
    expect(parse(['OnTrac'], [scan('2026-07-01T21:40:00Z', '')]).events?.map((event) => event.time)).toEqual(['2026-07-01T21:40:00.000Z']);
  });

  it('keeps the day of FedEx\'s pickup, which FedEx dates without a time, instead of a midnight', () => {
    const scan = (date: string, location: string, status: string) => ({ date, status, carrier: 0, location });
    const read = (carriers: string[], states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers, states }, number, identity()).events?.map(({ time, local_time, stage }) => ({ time, local_time, stage }));
    // Live shape: FedEx's own feed sends "Picked up" with a 00:00:00 time and no
    // offset; ParcelsApp writes it at 00:00, with a no-break space.
    expect(read(['FedEx'], [
      scan('2026-08-12T05:41:00Z', 'Example City, GA', 'Arrived at FedEx location'),
      scan('2026-08-11T00:00:00Z', 'Example City, GA', 'Picked\u00a0Up'),
    ])).toEqual([
      { time: '2026-08-12T09:41:00.000Z', local_time: undefined, stage: 'in_transit' },
      { time: undefined, local_time: '2026-08-11', stage: 'accepted' },
    ]);
    // A FedEx pickup at another time, another FedEx scan at 00:00 and another
    // carrier's pickup at 00:00 keep their instants.
    expect(read(['FedEx'], [
      scan('2026-08-12T00:00:00Z', 'Example City, GA', 'Departed FedEx Location'),
      scan('2026-08-11T16:20:00Z', 'Example City, GA', 'Picked Up'),
    ])?.map(({ time }) => time)).toEqual(['2026-08-12T04:00:00.000Z', '2026-08-11T20:20:00.000Z']);
    expect(read(['OnTrac'], [scan('2026-08-11T00:00:00Z', 'Example City, GA', 'Picked Up')])?.map(({ time }) => time))
      .toEqual(['2026-08-11T00:00:00.000Z']);
    // The rendered page gives the same day.
    expect(parseParcelsAppHtml(rendered(carrierRow('11 Aug 2026', '00:00', 'Picked Up', 'FedEx')), number).events?.[0])
      .toMatchObject({ local_time: '2026-08-11' });
    expect(parseParcelsAppHtml(rendered(carrierRow('11 Aug 2026', '00:00', 'Picked Up', 'FedEx')), number).events?.[0]?.time).toBeUndefined();
  });

  it('keeps the day of the steps USPS dates without a time, instead of a US midnight', () => {
    const read = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['USPS'], states }, number, identity())
      .events?.map(({ description, time, local_time }) => [description, time ?? local_time]);
    // Live shape: ParcelsApp writes them at 00:00 with no place, and a placed
    // scan's Pacific clock read them at 07:00 UTC. The facility scan of the
    // evening before keeps the next day's step.
    const facility = 'EXAMPLE CITY CA DISTRIBUTION CENTER';
    expect(read([
      { date: '2026-10-26T00:00:00Z', status: 'In Transit to Next Facility', carrier: 0 },
      { date: '2026-10-24T00:00:00Z', status: 'In Transit to Next Facility', carrier: 0 },
      { date: '2026-10-23T19:42:00Z', status: 'Arrived at USPS Regional Facility', carrier: 0, location: facility },
      { date: '2026-10-13T00:00:00Z', status: 'Pre-Shipment Info Sent to USPS, USPS Awaiting Item', carrier: 0 },
    ])).toEqual([
      ['In Transit to Next Facility', '2026-10-26'],
      ['Arrived at USPS Regional Facility', '2026-10-24T02:42:00.000Z'],
      ['In Transit to Next Facility', '2026-10-24'],
      ['Pre-Shipment Info Sent to USPS, USPS Awaiting Item', '2026-10-13'],
    ]);
    // The step at another time, and another USPS scan at 00:00, keep their instants.
    expect(read([
      { date: '2026-10-25T18:24:00Z', status: 'In Transit to Next Facility', carrier: 0 },
      { date: '2026-10-25T00:00:00Z', status: 'Departed USPS Regional Facility', carrier: 0, location: facility },
    ])).toEqual([
      ['In Transit to Next Facility', '2026-10-26T01:24:00.000Z'],
      ['Departed USPS Regional Facility', '2026-10-25T07:00:00.000Z'],
    ]);
    // The rendered page gives the same day.
    expect(parseParcelsAppHtml(rendered(carrierRow('24 Oct 2026', '00:00', 'In Transit to Next Facility', 'USPS')), number).events
      ?.map(({ time, local_time }) => [time, local_time])).toEqual([[undefined, '2026-10-24']]);
  });

  it('keeps the days of a network whose every scan the reply writes at 00:00', () => {
    const scan = (date: string, status: string, carrier = 0) => ({ date, status, carrier, location: 'Example_Hub (Example State)' });
    const read = (carriers: string[], states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers, states }, number, identity()).events?.map(({ time, local_time }) => time ?? local_time);
    // Shape of ParcelsApp's copies of Shiprocket's scans: days at 00:00, which Shiprocket gives to the minute.
    expect(read(['Shiprocket'], [
      scan('2026-10-15T00:00:00Z', 'Order Arrived at Facility'),
      scan('2026-10-14T00:00:00Z', 'In Transit - Trip Arrived'),
      scan('2026-10-13T00:00:00Z', 'In Transit - Shipment picked up'),
    ])).toEqual(['2026-10-15', '2026-10-14', '2026-10-13']);
    // Three scans on one day, a network with a scan at another time, or with only two scans, keep their instants.
    const instants = (states: Record<string, unknown>[], carriers = ['Shiprocket']) => read(carriers, states)?.every((value) => String(value).endsWith('Z'));
    expect(instants([scan('2026-10-13T00:00:00Z', 'Order Arrived at Facility'), scan('2026-10-13T00:00:00Z', 'In Transit - Trip Arrived'),
      scan('2026-10-13T00:00:00Z', 'In Transit - Shipment picked up')])).toBe(true);
    expect(instants([scan('2026-10-15T00:00:00Z', 'Order Arrived at Facility'), scan('2026-10-14T09:12:00Z', 'In Transit - Trip Arrived'),
      scan('2026-10-13T00:00:00Z', 'In Transit - Shipment picked up')])).toBe(true);
    expect(instants([scan('2026-10-14T00:00:00Z', 'In Transit - Trip Arrived'), scan('2026-10-13T00:00:00Z', 'In Transit - Shipment picked up')]))
      .toBe(true);
    // Another network's scans in the same reply keep theirs.
    expect(read(['Shiprocket', 'Example Parcel Co'], [
      scan('2026-10-16T08:30:00Z', 'Delivered', 1),
      scan('2026-10-15T00:00:00Z', 'Order Arrived at Facility'),
      scan('2026-10-14T00:00:00Z', 'In Transit - Trip Arrived'),
      scan('2026-10-13T00:00:00Z', 'In Transit - Shipment picked up'),
    ])?.[0]).toMatch(/^2026-10-16T08:30:00/);
  });

  it('keeps the days of a network whose scans the reply clocks by a count of seconds on one minute', () => {
    const scan = (date: string, status: string, carrier = 0) => ({ date, status, carrier });
    const parse = (carriers: string[], states: Record<string, unknown>[], timezone: string | null = null) =>
      parseParcelsAppResponse({ carriers, states }, number, identity(), timezone);
    const read = (carriers: string[], states: Record<string, unknown>[], timezone: string | null = null) =>
      parse(carriers, states, timezone).events?.map(({ time, local_time }) => time ?? local_time);
    // Shape of ParcelsApp's copies of CDEK's scans: their days, each at 07:00 with seconds counting them, which
    // CDEK's own lookup gives at their instants. The latest stays a scan with no time.
    const labels = ['Принят в городе отправителя', 'Отправлен в город получателя', 'В транзитном городе', 'Принят в городе получателя',
      'На доставке у курьера', 'Вручено'];
    const cdek = labels.map((status, index) => scan(`2026-10-${12 + index}T07:00:0${index}Z`, status)).reverse();
    const delivered = parse(['CDEK'], cdek);
    expect(delivered.events?.map(({ time, local_time }) => time ?? local_time))
      .toEqual(['2026-10-17', '2026-10-16', '2026-10-15', '2026-10-14', '2026-10-13', '2026-10-12']);
    expect(delivered).toMatchObject({ status: 'delivered', last_status_text: 'Вручено', last_update: null });
    // A count from 01, at 23:00, keeps the days of its digits.
    expect(read(['Example Parcel Co'], [scan('2026-10-15T23:00:04Z', 'Delivered'), scan('2026-10-14T23:00:03Z', 'Out for delivery'),
      scan('2026-10-14T23:00:02Z', 'In transit'), scan('2026-10-13T23:00:01Z', 'Accepted')])).toEqual(['2026-10-15', '2026-10-14', '2026-10-14', '2026-10-13']);
    // So does one from 00:00:01 that SEUR's clock would put on the UTC day before, in winter.
    expect(read(['SEUR'], [scan('2026-01-15T00:00:03.000Z', 'Entregado'), scan('2026-01-14T00:00:02.000Z', 'En reparto'),
      scan('2026-01-13T00:00:01.000Z', 'Admitido')], 'Europe/Madrid')).toEqual(['2026-01-15', '2026-01-14', '2026-01-13']);
    // Scans to the minute, seconds that skip, go back or carry milliseconds, a count on one day or of two scans keep their instants.
    const instants = (states: Record<string, unknown>[]) => read(['CDEK'], states)?.every((value) => String(value).endsWith('Z'));
    const run = (clocks: string[], days = clocks.map((_, index) => 15 - index)) =>
      clocks.map((clock, index) => scan(`2026-10-${days[index]}T${clock}Z`, labels[5 - index]!));
    expect(instants(run(['07:00:02', '07:00:01', '07:00:00']))).toBe(false);
    expect(instants(run(['16:05:00', '09:41:00', '11:20:00']))).toBe(true);
    expect(instants(run(['07:00:05', '07:00:02', '07:00:00']))).toBe(true);
    expect(instants(run(['07:00:02', '07:00:01', '07:00:02']))).toBe(true);
    expect(instants(run(['07:00:02.250', '07:00:01.250', '07:00:00.250']))).toBe(true);
    expect(instants(run(['07:00:02', '07:00:01.250', '07:00:00']))).toBe(true);
    expect(instants(run(['07:00:02', '07:01:01', '07:00:00']))).toBe(true);
    expect(instants(run(['07:00:02', '07:00:01', '07:00:00'], [15, 15, 15]))).toBe(true);
    expect(instants(run(['07:00:01', '07:00:00']))).toBe(true);
    // Four or more on one minute, each with seconds of its own, count the steps in any order: Pasarex's Spanish copies,
    // listed by day. Three, two on one second, or one on another minute keep their clocks.
    const pasarex = ['2026-10-17T05:59:59', '2026-10-17T05:59:56', '2026-10-15T05:59:58', '2026-10-13T05:59:55', '2026-10-13T05:59:54',
      '2026-10-13T05:59:53', '2026-10-13T05:59:52', '2026-10-11T05:59:51'];
    const steps = (dates: string[]) => read(['Example Parcel Co'], dates.map((date, index) => scan(`${date}.000Z`, `Paso ${index}`)));
    expect(steps(pasarex)).toEqual(pasarex.map((date) => date.slice(0, 10)));
    expect(steps(pasarex.slice(0, 4))).toEqual(pasarex.slice(0, 4).map((date) => date.slice(0, 10)));
    for (const dates of [pasarex.slice(0, 3), [...pasarex.slice(0, 3), '2026-10-13T05:59:58'], [...pasarex.slice(0, 3), '2026-10-13T05:58:55']]) {
      expect(steps(dates)?.every((value) => String(value).length > 10), dates.join()).toBe(true);
    }
    // Another network's scans in the same reply keep theirs.
    const mixed = read(['CDEK', 'Example Parcel Co'], [scan('2026-10-18T08:30:00Z', 'Delivered', 1), ...cdek]);
    expect(mixed?.[0]).toMatch(/^2026-10-18T08:30:00/);
    expect(mixed?.slice(1)).toEqual(['2026-10-17', '2026-10-16', '2026-10-15', '2026-10-14', '2026-10-13', '2026-10-12']);
    // Another network's copy of such a day's scan at 00:00:00 that day, in the same words as read (any delivery's alike) and with
    // no place, is that scan, as Cainiao relays a national post's delivery. Its other words, another day, a place or a time stay.
    const counted = [scan('2026-10-15T00:59:59Z', 'The parcel was delivered.'), scan('2026-10-14T00:59:58Z', 'In transit'),
      scan('2026-10-13T00:59:57Z', 'Accepted')];
    const relayed = (...states: Record<string, unknown>[]) => parse(['Example Post', 'Cainiao'], [...states, ...counted]).events
      ?.map(({ time, local_time, description, location }) => `${time ?? local_time} ${description} ${location ?? ''}`.trim());
    expect(relayed(scan('2026-10-15T00:00:00Z', 'Delivered', 1), scan('2026-10-15T00:00:00Z', 'Delivery in process', 1)))
      .toEqual(['2026-10-15 The parcel was delivered.', '2026-10-15T00:00:00.000Z Delivery in process', '2026-10-14 In transit', '2026-10-13 Accepted']);
    for (const copy of [scan('2026-10-14T00:00:00Z', 'Delivered', 1), scan('2026-10-15T09:30:00Z', 'Delivered', 1),
      { ...scan('2026-10-15T00:00:00Z', 'Delivered', 1), location: 'Example Hub' }]) {
      expect(relayed(copy), JSON.stringify(copy)).toHaveLength(4);
    }
    // The rendered page prints no seconds: there, a network's every scan on one minute, three or more over two days or more, is enough.
    const page = (rows: [string, string, string][]) => parseParcelsAppHtml(rendered(rows.map(([day, time, carrier], index) =>
      carrierRow(`${day} Oct 2026`, time, labels[5 - index]!, carrier)).join('')), number).events?.map(({ time, local_time }) => time ?? local_time);
    expect(page([['15', '07:00', 'CDEK'], ['14', '07:00', 'CDEK'], ['13', '07:00', 'CDEK']])).toEqual(['2026-10-15', '2026-10-14', '2026-10-13']);
    expect(page([['15', '16:05', 'CDEK'], ['14', '07:00', 'CDEK'], ['13', '07:00', 'CDEK']])?.every((value) => String(value).endsWith('Z'))).toBe(true);
    expect(page([['15', '07:00', 'CDEK'], ['15', '07:00', 'CDEK'], ['15', '07:00', 'CDEK']])?.every((value) => String(value).endsWith('Z'))).toBe(true);
    expect(page([['16', '08:30', 'Example Parcel Co'], ['15', '07:00', 'CDEK'], ['14', '07:00', 'CDEK'], ['13', '07:00', 'CDEK']])?.[0])
      .toMatch(/^2026-10-16T08:30:00/);
  });

  it('leaves out a midnight copy of a step the reply gives that day with a time, and keeps its network\'s other midnights\' days', () => {
    const at = (date: string, status: string, carrier = 0, location = 'Example Town Hub') => ({ date, status, carrier, location });
    const read = (states: Record<string, unknown>[], carriers = ['Example Parcel Co', 'Example Post']) => parseParcelsAppResponse({ carriers, states },
      number, identity(), 'America/New_York', Date.parse('2026-12-01T12:00:00Z')).events?.map(({ time, local_time, description }) =>
      `${time ?? local_time} ${description}`);
    // Shape of ParcelsApp's replies on Evri parcels: a network's steps at 00:00:00 at a place written one way, and one of them
    // again to the minute that day at the place written another.
    const midnight = [at('2026-11-30T00:00:00Z', 'Parcel in transit to the depot'), at('2026-11-30T00:00:00Z', 'Parcel sorted at the hub'),
      at('2026-11-30T00:00:00Z', 'Parcel received by the carrier')];
    const late = at('2026-11-30T21:01:00Z', 'Parcel in transit to the depot', 0, 'EXAMPLE TOWN HUB');
    const days = ['2026-12-01T02:01:00.000Z Parcel in transit to the depot', '2026-11-30 Parcel sorted at the hub', '2026-11-30 Parcel received by the carrier'];
    expect(read([late, ...midnight])).toEqual(days);
    // Another network's timed twin is one too, and both twins drop both copies.
    expect(read([{ ...late, carrier: 1 }, ...midnight])).toEqual(days);
    expect(read([late, at('2026-11-30T12:56:00Z', 'Parcel sorted at the hub', 1), ...midnight]))
      .toEqual([days[0], '2026-11-30T17:56:00.000Z Parcel sorted at the hub', days[2]]);
    // Midnight scans with no twin that day in the same words stay as they were read.
    for (const twin of [{ ...late, date: '2026-11-29T21:01:00Z' }, { ...late, status: 'Parcel in transit to the hub' }]) {
      expect(read([twin, ...midnight])?.filter((value) => value.startsWith('2026-11-30T05:00:00.000Z')), JSON.stringify(twin)).toHaveLength(3);
    }
    // The rendered page gives the same reading.
    const page = parseParcelsAppHtml(rendered([['21:01', 'Parcel in transit to the depot'], ['00:00', 'Parcel in transit to the depot'],
      ['00:00', 'Parcel sorted at the hub'], ['00:00', 'Parcel received by the carrier']]
      .map(([time, status]) => carrierRow('30 Nov 2026', time!, status!, 'Example Parcel Co')).join('')), number, 'America/New_York',
    Date.parse('2026-12-01T12:00:00Z'));
    expect(page.events?.map(({ time, local_time, description }) => `${time ?? local_time} ${description}`)).toEqual(days);
  });

  it('reads USPS, Canada Post, GOFO and SpeedPAK scans in the state, province or country their location names', () => {
    // Live shapes (2026-10-10): each carrier's local clock labeled UTC. USPS's
    // page, Canada Post's digits, GOFO's US feed and Orange Connex's offsets
    // agree with these readings.
    const times = (carriers: string[], states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers, states }, number, identity()).events?.map((scan) => scan.time);
    const scan = (date: string, location: string, status = 'In transit', carrier = 0) => ({ date, status, carrier, location });
    expect(times(['USPS'], [
      scan('2026-09-11T08:25:00Z', 'EXAMPLE CITY, NY 10001'),
      scan('2026-09-02T08:53:00Z', 'EXAMPLE CITY MI DISTRIBUTION CENTER'),
      scan('2026-08-28T05:01:00Z', 'EXAMPLE CITY CA NETWORK DISTRIBUTION CENTER'),
    ])).toEqual(['2026-09-11T12:25:00.000Z', '2026-09-02T12:53:00.000Z', '2026-08-28T12:01:00.000Z']);
    // Its processing and package sorting centres name their state too, with USPS's digits. Read on
    // the clock of the scan in Georgia before them, a Louisiana centre's came an hour early.
    expect(times(['USPS'], [
      scan('2026-11-05T21:36:00Z', 'EXAMPLE CITY LA PROCESSING CENTER'),
      scan('2026-11-05T02:12:00Z', 'EXAMPLE CITY PA PACKAGE SORTING CENTER'),
      scan('2026-11-04T09:23:00Z', 'EXAMPLE CITY, GA 12345'),
    ])).toEqual(['2026-11-06T03:36:00.000Z', '2026-11-05T07:12:00.000Z', '2026-11-04T14:23:00.000Z']);
    expect(times(['Canada Post'], [
      scan('2026-10-03T11:55:00Z', 'ISC EXAMPLE CITY IL (USPS), USA'),
      scan('2026-10-01T12:58:00Z', 'EXAMPLE CITY, ON, Canada'),
    ])).toEqual(['2026-10-03T16:55:00.000Z', '2026-10-01T16:58:00.000Z']);
    expect(times(['SpeedPAK'], [
      scan('2026-02-18T13:12:47Z', 'Example City Minnesota, United States of America'),
      scan('2026-02-02T21:42:33Z', 'Example City Il, United States of America'),
      scan('2026-01-28T11:47:02Z', 'Example City, People\'s Republic of China'),
    ])).toEqual(['2026-02-18T19:12:47.000Z', '2026-02-03T03:42:33.000Z', '2026-01-28T03:47:02.000Z']);
    // GOFO's US scans; a copy from another carrier, with no state and in its own words, moves with its scan.
    expect(parseParcelsAppResponse({ carriers: ['GoFo Express', 'Cainiao'], states: [
      scan('2026-10-03T16:01:13Z', 'Example City, FL', 'Delivered, Door/Yard.'),
      scan('2026-10-03T16:01:13Z', 'Example City', 'Delivered', 1),
      scan('2026-10-03T08:54:20Z', 'Example City, FL', 'Out for Delivery'),
    ] }, number, identity()).events?.map((event) => [event.time, event.description])).toEqual([
      ['2026-10-03T20:01:13.000Z', 'Delivered, Door/Yard.'],
      ['2026-10-03T12:54:20.000Z', 'Out for Delivery'],
    ]);
    // A town of Florida's Panhandle keeps Central time, as GOFO's own feed dates it, whichever way the state is written.
    expect(times(['GoFo Express'], [
      scan('2026-11-02T06:15:24Z', 'Pensacola, FL', 'Delivered, Door/Yard.'),
      scan('2026-11-01T22:40:00Z', 'Pensacola Florida, United States of America', 'Out for Delivery'),
      scan('2026-11-01T08:00:00Z', 'Tallahassee, FL'),
    ])).toEqual(['2026-11-02T12:15:24.000Z', '2026-11-02T04:40:00.000Z', '2026-11-01T13:00:00.000Z']);
    // A Canadian province written out, as YunExpress's and GOFO's copies of GOFO Canada's scans place them: Toronto's
    // clock, as GOFO Canada's own tracker dates the same scans.
    expect(times(['Yun Express', 'GoFo Express'], [
      scan('2026-12-03T15:04:00Z', 'Example Town,  Ontario', 'Delivered, Door/Yard.'),
      scan('2026-12-03T15:04:00Z', 'Example Town, Ontario', 'Delivered, Door/Yard.', 1),
      scan('2026-12-03T06:15:41Z', 'Example City,  Ontario', 'Out for Delivery'),
      scan('2026-12-02T12:59:59Z', 'Example Hub, Québec, Canada', 'Arrived at GOFO Regional Hub', 1),
    ])).toEqual(['2026-12-03T20:04:00.000Z', '2026-12-03T11:15:41.000Z', '2026-12-02T17:59:59.000Z']);
    // Texas's El Paso and Hudspeth counties keep Mountain time, as FedEx's own feed dates its Sierra Blanca scans.
    expect(times(['FedEx'], [
      scan('2026-11-04T18:07:00Z', 'HANKAMER, TX', 'On the way'),
      scan('2026-11-04T05:07:00Z', 'SIERRA BLANCA, TX', 'On the way'),
    ])).toEqual(['2026-11-05T00:07:00.000Z', '2026-11-04T12:07:00.000Z']);
  });

  it('reads USPS\'s scans in the United Kingdom, named in full, on its clock and as USPS\'s own map stages them', () => {
    // Live shape: USPS's wording with its place repeated, on the British post's wall clock labeled UTC.
    // Borrowing the clock of the scans in Florida before them, they came five hours after USPS's own rows.
    const uk = 'UNITED KINGDOM OF GREAT BRITAIN AND NORTHERN IRELAND';
    const scan = (date: string, status: string) => ({ date, status: `${status}, ${uk}`, carrier: 0, location: uk });
    expect(parseParcelsAppResponse({ carriers: ['USPS'], states: [
      scan('2026-10-23T07:12:00Z', 'Collect for Pick Up'),
      scan('2026-10-23T07:12:00Z', 'Payment of charges - Item being held, addressee being notified'),
      scan('2026-10-23T06:50:00Z', 'Out for Delivery'),
      { date: '2026-10-13T11:40:00Z', status: 'Arrived at USPS Facility, EXAMPLE CITY FL DISTRIBUTION CENTER', carrier: 0,
        location: 'EXAMPLE CITY FL DISTRIBUTION CENTER' },
    ] }, number, identity()).events?.slice(0, 3).map((event) => [event.time, event.stage])).toEqual([
      ['2026-10-23T06:12:00.000Z', 'ready_for_pickup'],
      ['2026-10-23T06:12:00.000Z', 'customs'],
      ['2026-10-23T05:50:00.000Z', 'out_for_delivery'],
    ]);
  });

  it('reads a mailer\'s label filed under USPS, its place after its wording, on its place\'s clock unless that dates it after the read', () => {
    // Live shapes: a label returned minutes after it under its UTC label came hours after the read
    // on its place's clock; older ones matched USPS's own row of it and a line's scans on that clock.
    const label = 'Shipping Label Created, EXAMPLE CITY, CA 12345';
    const read = (readAt: string) => parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-03T04:40:00Z', status: label, carrier: 0, location: 'EXAMPLE CITY, CA 12345' },
    ] }, number, identity(), null, Date.parse(readAt)).events?.map((scan) => [scan.time, scan.time_zone_basis ?? null]);
    expect(read('2026-11-03T04:49:00Z')).toEqual([['2026-11-03T04:40:00.000Z', 'label']]);
    expect(read('2026-11-06T00:00:00Z')).toEqual([['2026-11-03T12:40:00.000Z', 'place']]);
    expect(parseParcelsAppHtml(rendered(carrierRow('03 Nov 2026', '04:40', label, 'USPS')), number, 'America/New_York',
      Date.parse('2026-11-03T04:49:00Z')).events?.[0]?.time).toBe('2026-11-03T04:40:00.000Z');
    // Live shape: a label printed at a post office kept its instant in later reads; on its place's
    // clock it came three hours after USPS took the item.
    const printed = 'Shipping Label Created, EXAMPLE TOWN, GA 30301';
    expect(parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-19T16:36:00Z', status: 'Departed Post Office', carrier: 0, location: 'EXAMPLE TOWN, GA 30301' },
      { date: '2026-11-19T16:05:00Z', status: 'USPS in possession of item', carrier: 0, location: 'EXAMPLE TOWN, GA 30301' },
      { date: '2026-11-19T19:18:00Z', status: printed, carrier: 0, location: 'EXAMPLE TOWN, GA 30301' },
    ] }, number, identity(), null, Date.parse('2026-11-25T00:00:00Z')).events?.map((scan) => [scan.time, scan.description])).toEqual([
      ['2026-11-19T21:36:00.000Z', 'Departed Post Office'],
      ['2026-11-19T21:05:00.000Z', 'USPS in possession of item'],
      ['2026-11-19T19:18:00.000Z', 'Shipping Label Created'],
    ]);
  });

  it('reads a label as USPS words it on its place\'s clock, as USPS\'s adapter reads it', () => {
    expect(parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-05T09:12:00Z', status: 'Arrived at USPS Regional Facility', carrier: 0, location: 'EXAMPLE CITY TX DISTRIBUTION CENTER' },
      { date: '2026-11-03T05:54:00Z', status: 'Shipping Label Created', carrier: 0, location: 'EXAMPLE CITY, TX 75001' },
      { date: '2026-11-03T05:50:00Z', status: 'Shipping Label Created, USPS Awaiting Item, EXAMPLE CITY, TX', carrier: 0, location: 'EXAMPLE CITY, TX' },
    ] }, number, identity(), null, Date.parse('2026-11-06T00:00:00Z')).events?.map((scan) => [scan.time, scan.description])).toEqual([
      ['2026-11-05T15:12:00.000Z', 'Arrived at USPS Regional Facility'],
      ['2026-11-03T11:54:00.000Z', 'Shipping Label Created'],
      ['2026-11-03T11:50:00.000Z', 'Shipping Label Created, USPS Awaiting Item'],
    ]);
  });

  it('reads a shipping partner\'s steps filed under USPS on their place\'s clock, as USPS dates them', () => {
    // Live shape: USPS's own tracker dated the pickup and the arrival on these digits, on their
    // place's clock. Read as an instant, the departure came before the arrival at the same facility.
    const at = (states: Record<string, unknown>[], readAt: string) => parseParcelsAppResponse({ carriers: ['USPS', 'GlobalEco'], states },
      number, identity(), null, Date.parse(readAt)).events?.map((scan) => [scan.time, scan.description]);
    expect(at([
      { date: '2026-11-05T08:35:00Z', status: 'Departed Shipping Partner Facility, EXAMPLE CITY, NV 12345', carrier: 0, location: 'EXAMPLE CITY, NV 12345' },
      { date: '2026-11-05T05:15:00Z', status: 'Arrived Shipping Partner Facility, EXAMPLE CITY, NV 12345', carrier: 0, location: 'EXAMPLE CITY, NV 12345' },
      { date: '2026-10-30T19:20:00Z', status: 'Picked up by Shipping Partner, EXAMPLE CITY, WA 12345', carrier: 0, location: 'EXAMPLE CITY, WA 12345' },
    ], '2026-11-06T18:00:00Z')).toEqual([
      ['2026-11-05T16:35:00.000Z', 'Departed Shipping Partner Facility'],
      ['2026-11-05T13:15:00.000Z', 'Arrived Shipping Partner Facility'],
      ['2026-10-31T02:20:00.000Z', 'Picked up by Shipping Partner'],
    ]);
  });

  it("keeps USPS's step to its next facility on the clock of the one it left once a scan names the next, as USPS's adapter does", () => {
    const states = [
      { date: '2026-11-04T10:20:00Z', status: 'Arrived at USPS Facility', carrier: 0, location: 'EXAMPLE CITY TX DISTRIBUTION CENTER' },
      { date: '2026-11-03T06:10:00Z', status: 'In Transit to Next Facility', carrier: 0 },
      { date: '2026-11-02T16:45:00Z', status: 'Departed USPS Facility', carrier: 0, location: 'EXAMPLE CITY CA DISTRIBUTION CENTER' },
    ];
    const step = (rows: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['USPS'], states: rows }, number, identity(), null,
      Date.parse('2026-11-08T18:00:00Z')).events!.find((scan) => /next facility/i.test(scan.description!));
    expect(step(states.slice(1))).toMatchObject({ time: '2026-11-03T14:10:00.000Z', time_zone: 'America/Los_Angeles', time_zone_basis: 'neighbour' });
    expect(step(states)).toMatchObject({ time: '2026-11-03T14:10:00.000Z', time_zone: 'America/Los_Angeles', time_zone_basis: 'neighbour' });
  });

  it("reads UPS's facility scan of a Ground Saver parcel filed under USPS on Eastern time, as USPS's adapter does", () => {
    const upsNumber = '92612900000000000000000007';
    const place = 'EXAMPLE CITY, NV 12345';
    expect(parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-05T17:05:00Z', status: `Arrived at USPS Facility, ${place}`, carrier: 0, location: place },
      { date: '2026-11-05T08:35:00Z', status: `Departed Shipping Partner Facility, ${place}`, carrier: 0, location: place },
    ] }, upsNumber, identity(upsNumber), null, Date.parse('2026-11-08T18:00:00Z')).events?.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis])).toEqual([
      ['2026-11-06T01:05:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-11-05T13:35:00.000Z', 'America/New_York', 'carrier'],
    ]);
    // A Mail Innovations parcel's history has its arrival at a facility: its scans are on the place's clock.
    expect(parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-05T08:35:00Z', status: `Departed Shipping Partner Facility, ${place}`, carrier: 0, location: place },
      { date: '2026-11-05T03:10:00Z', status: `Arrived Shipping Partner Facility, ${place}`, carrier: 0, location: place },
    ] }, upsNumber, identity(upsNumber), null, Date.parse('2026-11-08T18:00:00Z')).events?.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis])).toEqual([
      ['2026-11-05T16:35:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-11-05T11:10:00.000Z', 'America/Los_Angeles', 'place'],
    ]);
  });

  it("reads Canada Post's scans filed under USPS in Canada alone on Eastern time, as USPS's adapter does", () => {
    const status = 'Customs Clearance Processing Complete, CANADA';
    expect(parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-06T17:40:00Z', status, carrier: 0, location: 'CANADA' },
      { date: '2026-11-04T09:30:00Z', status: 'Arrived at USPS Facility', carrier: 0, location: 'EXAMPLE CITY CA DISTRIBUTION CENTER' },
    ] }, number, identity(), null, Date.parse('2026-11-08T18:00:00Z')).events?.map((scan) => [scan.time, scan.time_zone])).toEqual([
      ['2026-11-06T22:40:00.000Z', 'America/Toronto'], ['2026-11-04T17:30:00.000Z', 'America/Los_Angeles'],
    ]);
  });

  it('keeps the day of a shipping partner\'s step filed under UPS at 00:00, which UPS dates to the minute', () => {
    // Live shape: ParcelsApp wrote the partner's departure at 00:00, where UPS's own lookup has it
    // that morning; read on the place's clock, it came at a California midnight.
    const departed = 'Departed Shipping Partner Facility, EXAMPLE CITY, CA 12345';
    const read = (date: string) => parseParcelsAppResponse({ carriers: ['UPS'], states: [
      { date: '2026-11-06T04:43:00Z', status: 'Processing at UPS Facility', carrier: 0, location: 'EXAMPLE CITY, CA, US' },
      { date, status: departed, carrier: 0, location: 'EXAMPLE CITY, CA 12345' },
    ] }, number, identity(), null, Date.parse('2026-11-06T18:00:00Z')).events?.map((scan) => [scan.time, scan.local_time, scan.description]);
    expect(read('2026-11-06T00:00:00Z')).toEqual([
      ['2026-11-06T12:43:00.000Z', undefined, 'Processing at UPS Facility'],
      [undefined, '2026-11-06', 'Departed Shipping Partner Facility'],
    ]);
    // Given its minute, it keeps its place's clock.
    expect(read('2026-11-06T07:43:00Z')?.[0]).toEqual(['2026-11-06T15:43:00.000Z', undefined, 'Departed Shipping Partner Facility']);
  });

  it('holds back a USPS scan its place dates after the read, until a read catches up with it', () => {
    // ParcelsApp gave these two scans their instants minutes and hours after them; read on
    // Georgia's clock they came after the read. Hours later it gave them Georgia's digits.
    const states = (post: string, facility: string) => [
      { date: post, status: 'Arrived at Post Office, EXAMPLE CITY, GA 12345', carrier: 0, location: 'EXAMPLE CITY, GA 12345' },
      { date: facility, status: 'Arrived at USPS Facility, EXAMPLE CITY, GA 12345', carrier: 0, location: 'EXAMPLE CITY, GA 12345' },
      { date: '2026-11-06T02:00:00Z', status: 'Departed USPS Facility', carrier: 0, location: 'EXAMPLE CITY FL DISTRIBUTION CENTER' },
    ];
    const at = (post: string, facility: string, readAt: string) => parseParcelsAppResponse({ carriers: ['USPS'], states: states(post, facility) },
      number, identity(), null, Date.parse(readAt)).events?.map((scan) => scan.time);
    expect(at('2026-11-06T11:31:00Z', '2026-11-06T08:55:00Z', '2026-11-06T11:45:00Z')).toEqual(['2026-11-06T07:00:00.000Z']);
    expect(at('2026-11-06T06:31:00Z', '2026-11-06T03:55:00Z', '2026-11-06T18:47:00Z'))
      .toEqual(['2026-11-06T11:31:00.000Z', '2026-11-06T08:55:00.000Z', '2026-11-06T07:00:00.000Z']);
  });

  it('reads USPS\'s own scan with its place after its wording on that place\'s clock', () => {
    // USPS's own tracker dated these five hours after ParcelsApp's digits, on Kentucky's and
    // Georgia's Eastern time; a midday pickup read on UTC came at seven in the morning.
    const at = (status: string, location: string) => parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-04T12:07:00Z', status, carrier: 0, location },
    ] }, number, identity(), null, Date.parse('2026-11-06T07:00:00Z')).events?.[0]?.time;
    expect(at('USPS picked up item, EXAMPLE CITY, KY 12345', 'EXAMPLE CITY, KY 12345')).toBe('2026-11-04T17:07:00.000Z');
    expect(at('Accepted at USPS Facility, EXAMPLE CITY, GA 12345', 'EXAMPLE CITY, GA 12345')).toBe('2026-11-04T17:07:00.000Z');
    expect(at('USPS in possession of item, EXAMPLE CITY, CA 12345', 'EXAMPLE CITY, CA 12345')).toBe('2026-11-04T20:07:00.000Z');
  });

  it('leaves out the location USPS\'s rows repeat after their wording, so they read as USPS\'s own', () => {
    const read = (status: string, location: string) => parseParcelsAppResponse({ carriers: ['USPS'], states: [
      { date: '2026-11-04T12:07:00Z', status, carrier: 0, location },
    ] }, number, identity(), null, Date.parse('2026-11-06T07:00:00Z')).events?.[0];
    expect(read('Departed USPS Facility, EXAMPLE CITY, KY 12345', 'EXAMPLE CITY, KY 12345')).toMatchObject({
      description: 'Departed USPS Facility', location: 'EXAMPLE CITY, KY 12345', time: '2026-11-04T17:07:00.000Z' });
    expect(read('Delivered, In/At Mailbox, EXAMPLE CITY,  KY 12345', 'Example City, KY 12345')).toMatchObject({
      description: 'Delivered, In/At Mailbox', location: 'Example City, KY 12345', stage: 'delivered' });
    // Another place after the wording, or the place alone, stays the wording.
    expect(read('Departed USPS Facility, OTHER CITY, KY 12345', 'EXAMPLE CITY, KY 12345')?.description)
      .toBe('Departed USPS Facility, OTHER CITY, KY 12345');
    expect(read('EXAMPLE CITY, KY 12345', 'EXAMPLE CITY, KY 12345')?.description).toBe('EXAMPLE CITY, KY 12345');
  });

  it('lends a wall-clock scan with no place the clock of its network\'s nearest placed scan, as a guess', () => {
    const times = (carriers: string[], states: Record<string, unknown>[], timezone: string | null = null) =>
      parseParcelsAppResponse({ carriers, states }, number, identity(), timezone).events?.map((scan) => scan.time);
    const scan = (date: string, location?: string, carrier = 0) => ({ date, status: 'In transit', carrier, ...(location ? { location } : {}) });
    // The scan just before it; for the first scans, the one just after.
    expect(times(['USPS'], [
      scan('2026-08-30T23:05:00Z'),
      scan('2026-08-30T18:00:00Z', 'EXAMPLE CITY IN DISTRIBUTION CENTER'),
      scan('2026-08-28T11:42:00Z'),
      scan('2026-08-28T05:01:00Z', 'EXAMPLE CITY CA DISTRIBUTION CENTER'),
      scan('2026-08-23T21:51:00Z'),
    ])).toEqual([
      '2026-08-31T03:05:00.000Z', // Eastern, from Indiana
      '2026-08-30T22:00:00.000Z',
      '2026-08-28T18:42:00.000Z', // Pacific, from California
      '2026-08-28T12:01:00.000Z',
      '2026-08-24T04:51:00.000Z', // Pacific, from the scan after it
    ]);
    // Only a zone the location allows: a scan in the US skips a Canadian or a Chinese one.
    expect(times(['Canada Post'], [
      scan('2026-10-10T06:10:00Z', 'USA'),
      scan('2026-10-03T11:55:00Z', 'ISC EXAMPLE CITY IL (USPS), USA'),
      scan('2026-10-02T01:11:00Z', 'EXAMPLE-A, Canada'),
      scan('2026-10-01T12:58:00Z', 'EXAMPLE CITY, ON, Canada'),
    ])).toEqual(['2026-10-10T11:10:00.000Z', '2026-10-03T16:55:00.000Z', '2026-10-02T05:11:00.000Z', '2026-10-01T16:58:00.000Z']);
    expect(times(['SpeedPAK'], [
      scan('2026-02-02T21:42:33Z', 'Example City Il, United States of America'),
      scan('2026-02-02T10:09:00Z', 'United States of America'),
      scan('2026-01-31T17:07:00Z', 'People\'s Republic of China'),
    ])).toEqual(['2026-02-03T03:42:33.000Z', '2026-02-02T16:09:00.000Z', '2026-01-31T09:07:00.000Z']);
    // 4PX's "US" alone takes the US scan before it.
    expect(parseParcelsAppResponse({ carriers: ['4PX Express'], states: [
      { date: '2026-05-25T09:36:43Z', status: 'Arrived at usps regional facility', carrier: 0, location: 'US    EXAMPLE CITY NY DISTRIBUTION CENTER' },
      { date: '2026-05-25T07:39:05Z', status: 'In transit to next facility', carrier: 0, location: 'US    ' },
      { date: '2026-05-25T06:10:36Z', status: 'Departed usps regional facility', carrier: 0, location: 'US    EXAMPLE CITY NY DISTRIBUTION CENTER' },
    ] }, number, identity()).events?.map((event) => event.time))
      .toEqual(['2026-05-25T13:36:43.000Z', '2026-05-25T11:39:05.000Z', '2026-05-25T10:10:36.000Z']);
    // With nothing to borrow, routing's zone, unless the location rules it out.
    expect(times(['EMS'], [scan('2026-09-11T23:38:00+00:00', 'Example Office')], 'Europe/London')).toEqual(['2026-09-11T22:38:00.000Z']);
    expect(times(['EMS'], [scan('2026-09-11T23:38:00+00:00', 'Example Office'), scan('2026-09-10T11:36:00+00:00', 'Example City, Germany')],
      'Europe/London')).toEqual(['2026-09-11T21:38:00.000Z', '2026-09-10T09:36:00.000Z']);
    expect(times(['EMS'], [scan('2026-09-11T23:38:00+00:00', 'United States')], 'Europe/London')).toEqual(['2026-09-11T23:38:00.000Z']);
    // Canada Post's "USA" names the US for other carriers' guesses too.
    expect(times(['Yodel'], [scan('2026-09-11T23:38:00Z', 'Example City, USA')])).toEqual(['2026-09-11T23:38:00.000Z']);
  });

  it('copies a placed scan of another carrier, reads known clocks, and keeps the label of a wall-clock scan with no other zone', () => {
    const reply = (carriers: string[], states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers, states }, number, identity());
    const scan = (date: string, location?: string, carrier = 0, status = 'In transit') => ({ date, status, carrier, ...(location ? { location } : {}) });
    // The same digits and wording as another carrier's placed scan: a copy, on
    // its clock, and one scan with it. A scan of the network before it lends
    // that clock to the next with other wording.
    expect(reply(['EMS', 'Japan Post'], [
      scan('2026-07-08T14:50:00+00:00', '10001', 0, 'Delivered'),
      scan('2026-07-08T14:50:00Z', 'UNITED KINGDOM', 1, 'Delivered'),
      scan('2026-07-08T06:11:00+00:00', '10001', 0, 'Out for delivery'),
      scan('2026-07-08T06:11:00Z', 'UNITED KINGDOM', 1, 'Item out for physical delivery'),
    ]).events?.map((event) => [event.time, event.description])).toEqual([
      ['2026-07-08T13:50:00.000Z', 'Delivered'],
      ['2026-07-08T05:11:00.000Z', 'Out for delivery'],
      ['2026-07-08T05:11:00.000Z', 'Item out for physical delivery'],
    ]);
    // GOFO's labels on Pacific time and Cainiao's origin leg on China time,
    // whatever their neighbours; Cainiao's other scans borrow as any other.
    expect(reply(['GoFo Express', 'Cainiao'], [
      scan('2026-10-03T16:01:13Z', 'Example City, FL', 0, 'Delivered'),
      scan('2026-10-03T16:01:13Z', 'Example City', 1, 'Delivered'),
      scan('2026-10-01T21:26:36Z', undefined, 1, 'Leaving customs'),
      scan('2026-09-28T03:35:09Z', undefined, 1, 'Order received successfully'),
      scan('2026-09-27T12:34:50Z', undefined, 0, 'Shipping Label Created'),
    ]).events?.map((event) => event.time)).toEqual([
      '2026-10-03T20:01:13.000Z',
      '2026-10-02T01:26:36.000Z',
      '2026-09-27T19:35:09.000Z',
      '2026-09-27T19:34:50.000Z',
    ]);
    // With no other zone, ParcelsApp's label, as before these steps: never an undated scan.
    for (const [carriers, states] of [
      [['Canada Post'], [scan('2026-10-10T06:10:00Z', 'USA'), scan('2026-10-01T12:58:00Z', 'EXAMPLE CITY, ON, Canada')]],
      [['USPS', 'UPS'], [scan('2026-10-10T06:10:00Z'), scan('2026-10-04T15:24:00Z', 'Example City, NY', 1)]],
      [['EMS'], [scan('2026-10-10T06:10:00Z', '10001'), scan('2026-10-04T15:24:00Z', 'EXAMPLE CITY')]],
      [['Cainiao'], [scan('2026-10-10T06:10:00Z'), scan('2026-10-04T15:24:00Z', 'Example Town')]],
      [['EcoScooting'], [scan('2026-10-10T06:10:00Z'), scan('2026-10-04T15:24:00Z')]],
    ] as const) {
      const result = reply([...carriers], [...states]);
      expect(result, carriers.join()).toMatchObject({ last_update: '2026-10-10T06:10:00.000Z' });
      expect(result.undated_event_count, carriers.join()).toBeUndefined();
    }
    // A 4PX scan nothing places keeps its label.
    expect(reply(['4PX Express'], [scan('2026-05-23T10:00:38Z')]).last_update).toBe('2026-05-23T10:00:38.000Z');
    // The rendered page prints no location: routing's zone, a known clock, or the label.
    const page = rendered(carrierRow('10 Oct 2026', '06:10', 'Out for delivery', 'USPS')
      + carrierRow('27 Sep 2026', '12:34', 'Shipping Label Created', 'GoFo Express'));
    expect(parseParcelsAppHtml(page, number).events?.map((event) => event.time)).toEqual(['2026-10-10T06:10:00.000Z', '2026-09-27T19:34:00.000Z']);
    expect(parseParcelsAppHtml(page, number, 'America/New_York').events?.[0]?.time).toBe('2026-10-10T10:10:00.000Z');
  });

  it('reads 4PX scans under its fixed fields on the wall clock of their dates', () => {
    // Live shape: 4PX's fixed fields, and dates that are the wall clocks 4PX's
    // page shows, under a UTC label. The page gives the offsets: its scans up
    // to the departing flight on China time, the rest in the US.
    const result = parseParcelsAppResponse({ carriers: ['4PX Express'], destinationCode: 'US', states: [
      { date: '2026-05-26T14:30:03Z', status: 'Delivered, in/at mailbox', carrier: 0, location: 'US  NY  EXAMPLE CITY 10001' },
      { date: '2026-05-25T09:36:43Z', status: 'Arrived at usps regional facility', carrier: 0, location: 'US    EXAMPLE CITY NY DISTRIBUTION CENTER' },
      { date: '2026-05-23T18:00:38Z', status: 'Customs clearance agent received the shipment in destnation country.\n', carrier: 0 },
      { date: '2026-05-23T12:22:00Z', status: 'Arrival to the destination airport', carrier: 0 },
      { date: '2026-05-23T01:27:00Z', status: 'Departure from the original airport', carrier: 0 },
      { date: '2026-05-21T20:35:30Z', status: 'Pickup scanned, in transit to warehouse', carrier: 0, location: 'CN' },
      { date: '2026-05-21T17:08:01Z', status: 'Shipping label created, usps awaiting item', carrier: 0, location: 'US  NY  EXAMPLE CITY 10001' },
      { date: '2026-05-21T17:04:13Z', status: 'Parcel information received', carrier: 0 },
    ] }, number, identity());
    expect(result.events?.map((scan) => [scan.time, scan.location])).toEqual([
      ['2026-05-26T18:30:03.000Z', 'US NY EXAMPLE CITY 10001'], // 14:30:03 in New York
      ['2026-05-25T13:36:43.000Z', 'US EXAMPLE CITY NY DISTRIBUTION CENTER'],
      // In the US, from the US scans after them, as guesses: 18:00:38 and
      // 12:22 in New York on 4PX's page.
      ['2026-05-23T22:00:38.000Z', undefined],
      ['2026-05-23T16:22:00.000Z', undefined],
      ['2026-05-22T17:27:00.000Z', undefined], // China time
      ['2026-05-21T21:08:01.000Z', 'US NY EXAMPLE CITY 10001'], // the US label, 17:08:01 in New York
      ['2026-05-21T12:35:30.000Z', 'CN'],
      ['2026-05-21T09:04:13.000Z', undefined], // China time, not the label's US one after it
    ]);
    expect(result.undated_event_count).toBeUndefined();
  });

  it('reads 4PX scans on their wall clocks where its fields and its destination partner\'s places mix', () => {
    // Live shape: a bare "FR" from 4PX's fields beside the partner's towns, and
    // dates that are the wall clocks of 4PX's page, which gives each its
    // place's offset. The partner's first sorting center has no place.
    const result = parseParcelsAppResponse({ carriers: ['4PX Express'], destination: 'France', states: [
      { date: '2026-10-16T15:55:00Z', status: 'Your shipment has departed from the transit origin', carrier: 0, location: 'FR' },
      { date: '2026-10-16T09:41:20Z', status: 'Your shipment has arrived at sorting center', carrier: 0, location: 'Example Town' },
      { date: '2026-10-16T09:29:01Z', status: 'Your shipment has arrived at the transit destination', carrier: 0, location: 'FR' },
      { date: '2026-10-16T04:08:35Z', status: 'Your shipment has been processed at sorting center and ready for shipping', carrier: 0 },
      { date: '2026-10-15T08:30:00Z', status: 'Arrival to the destination airport', carrier: 0 },
      { date: '2026-10-15T04:18:58Z', status: 'Departure from the original airport', carrier: 0 },
      { date: '2026-10-07T19:45:38Z', status: 'Shipment picked up', carrier: 0, location: 'Example City,China' },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-10-16T13:55:00.000Z', // 15:55 in France
      '2026-10-16T07:41:20.000Z', // in France, from the scan before it, a guess
      '2026-10-16T07:29:01.000Z',
      '2026-10-16T02:08:35.000Z', // in the destination, from a scan placed there
      '2026-10-15T06:30:00.000Z',
      '2026-10-14T20:18:58.000Z',
      '2026-10-07T11:45:38.000Z',
    ]);
    expect(result.destination_country).toBe('FR');
  });

  it('reads 4PX scans whose places ParcelsApp rewrote on the wall clock of their dates', () => {
    // Live shape (2026-10-11): "United States", "Hong Kong", "US 12345" in
    // place of 4PX's fields, and dates that are the wall clocks themselves.
    // 4PX's page gives the offsets.
    const result = parseParcelsAppResponse({ carriers: ['4PX Express'], destination: 'United States', states: [
      { date: '2026-03-23T13:49:00Z', status: 'Delivered, front door/porch', carrier: 0, location: 'EXAMPLE CITY, IN, US 12345' },
      { date: '2026-03-21T09:40:00Z', status: 'Arrived at usps regional facility', carrier: 0,
        location: 'EXAMPLE CITY IN DISTRIBUTION CENTER, US 12345' },
      { date: '2026-03-19T21:35:00Z', status: 'Handed over to last mile', carrier: 0 },
      { date: '2026-03-18T03:06:00Z', status: 'Hand over to airline', carrier: 0 },
      { date: '2026-03-17T09:53:32Z', status: 'Depart from facility to service provider', carrier: 0, location: 'Hong Kong' },
      { date: '2026-03-14T02:40:00Z', status: 'Picked up by shipping partner, usps awaiting item', carrier: 0, location: 'EXAMPLE CITY, IL, US 12345' },
      { date: '2026-03-09T15:04:41Z', status: 'Parcel information received', carrier: 0 },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-03-23T17:49:00.000Z', // 13:49 in Indiana
      '2026-03-21T13:40:00.000Z',
      '2026-03-20T02:35:00.000Z', // in the US: Illinois's clock, from the scan before it, a guess
      '2026-03-17T19:06:00.000Z',
      '2026-03-17T01:53:32.000Z',
      '2026-03-14T07:40:00.000Z',
      '2026-03-09T07:04:41.000Z',
    ]);
    expect(result.undated_event_count).toBeUndefined();
    expect(result.destination_country).toBe('US');
  });

  it('reads Cainiao\'s warehouse and origin sorting center on China time', () => {
    // AliExpress's feed dates the same scans +08:00; ParcelsApp labels the digits UTC.
    // ParcelsApp words the sorting center's refusal "Inbound failure", at the second Cainiao's own feed dates +08:00.
    const result = parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'FR', states: [
      { date: '2026-10-16T13:52:01Z', status: 'Departed from sorting center', carrier: 0, location: 'Example Town' },
      { date: '2026-10-16T11:54:16Z', status: 'Processing at sorting center', carrier: 0, location: 'Example Town' },
      { date: '2026-10-16T09:15:19Z', status: 'Inbound failure in sorting center', carrier: 0, location: 'Example Town' },
      { date: '2026-10-16T08:01:25Z', status: 'Package shipped out from warehouse', carrier: 0 },
      { date: '2026-10-16T06:30:00Z', status: 'Package ready for shipping from warehouse', carrier: 0 },
      { date: '2026-10-16T04:42:10Z', status: 'Product sorting is completed', carrier: 0 },
      { date: '2026-10-16T03:07:09Z', status: 'Shipment information received by warehouse electronically', carrier: 0 },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-10-16T05:52:01.000Z',
      '2026-10-16T03:54:16.000Z',
      '2026-10-16T01:15:19.000Z',
      '2026-10-16T00:01:25.000Z',
      '2026-10-15T22:30:00.000Z',
      '2026-10-15T20:42:10.000Z',
      '2026-10-15T19:07:09.000Z',
    ]);
    // The consolidation warehouse's own steps, which Cainiao's reply dates +08:00, whatever routing's zone.
    const consolidated = parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'IT', states: [
      { date: '2026-10-29T13:53:00Z', status: 'Departed from warehouse', carrier: 0 },
      { date: '2026-10-29T12:51:15Z', status: 'Received by warehouse', carrier: 0 },
      { date: '2026-10-29T09:11:22Z', status: 'Arrived at warehouse', carrier: 0 },
    ] }, number, identity(), 'Europe/Rome');
    expect(consolidated.events?.map((scan) => scan.time)).toEqual([
      '2026-10-29T05:53:00.000Z', '2026-10-29T04:51:15.000Z', '2026-10-29T01:11:22.000Z',
    ]);
  });

  it('reads Cainiao\'s import customs and last mile on the destination\'s clock, the UK\'s last mile as labeled', () => {
    // Cainiao's own feed (2026-10-11): its origin leg on China time, import
    // customs and the last mile on the destination's clock, the UK's last mile
    // on GMT in July.
    const times = (destinationCode: string, states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode, states }, number, identity()).events?.map((scan) => scan.time);
    const scan = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const states = [
      scan('2026-07-10T14:00:00Z', 'Delivered'),
      scan('2026-07-08T09:00:00Z', 'Import customs clearance complete'),
      scan('2026-07-01T10:00:00Z', 'Leave the warehouse'),
    ];
    expect(times('BE', states)).toEqual(['2026-07-10T12:00:00.000Z', '2026-07-08T07:00:00.000Z', '2026-07-01T02:00:00.000Z']);
    expect(times('GB', states)).toEqual(['2026-07-10T14:00:00.000Z', '2026-07-08T08:00:00.000Z', '2026-07-01T02:00:00.000Z']);
    expect(times('RE', states)).toEqual(['2026-07-10T10:00:00.000Z', '2026-07-08T05:00:00.000Z', '2026-07-01T02:00:00.000Z']);
    // Whatever clock the parcel's own carrier keeps: on Spring GDS's Dutch clock the UK's receipt came an hour before Royal Mail's own.
    expect(parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'GB', states: [scan('2026-12-03T15:48:00Z', 'Received by local delivery company')] },
      number, identity(), 'Europe/Amsterdam').events).toMatchObject([{ time: '2026-12-03T15:48:00.000Z', time_zone: 'UTC' }]);
    // A parcel bound for Portugal clears customs and is sorted in Spain, then
    // delivered in Portugal; a neighbour placed there lends the sorting no clock.
    expect(times('PT', [
      scan('2026-07-10T16:23:11Z', 'Delivered', 'Example Town'),
      scan('2026-07-10T06:09:16Z', 'Your shipment has been accepted by delivery carrier', 'Portugal'),
      scan('2026-07-09T12:03:35Z', 'Your shipment has arrived at sorting center', 'Example Hub'),
      scan('2026-07-08T19:29:00Z', 'Leaving customs'),
      scan('2026-07-08T18:36:00Z', 'Import customs clearance complete'),
    ])).toEqual([
      '2026-07-10T15:23:11.000Z', '2026-07-10T05:09:16.000Z', '2026-07-09T10:03:35.000Z', '2026-07-08T17:29:00.000Z',
      '2026-07-08T16:36:00.000Z',
    ]);
    // A parcel bound for Latvia clears customs at the European hub, on Central European time, after the hub's arrival.
    expect(times('LV', [
      scan('2026-11-27T19:05:27Z', 'Import customs clearance complete'),
      scan('2026-11-27T18:51:35Z', 'Arrived at customs'),
      scan('2026-11-27T01:06:00Z', 'Arrived at linehaul office'),
    ])).toEqual(['2026-11-27T18:05:27.000Z', '2026-11-27T17:51:35.000Z', '2026-11-27T00:06:00.000Z']);
    expect(times('LV', [scan('2026-07-10T14:00:00Z', 'Delivered')])).toEqual(['2026-07-10T11:00:00.000Z']);
    // So does one bound for Lithuania: on Vilnius's clock, its customs came an hour before AliExpress's own.
    expect(times('LT', [
      scan('2026-12-12T09:50:43Z', 'Leaving customs'),
      scan('2026-12-11T12:30:20Z', 'Import clearance start'),
    ])).toEqual(['2026-12-12T08:50:43.000Z', '2026-12-11T11:30:20.000Z']);
    // On one to Australia or New Zealand they start on China's clock and end on the destination's.
    const pacific = [scan('2026-12-15T17:09:20Z', 'Import customs clearance complete'), scan('2026-12-15T03:50:15Z', 'Import clearance start')];
    expect(times('NZ', pacific)).toEqual(['2026-12-15T04:09:20.000Z', '2026-12-14T19:50:15.000Z']);
    expect(times('AU', pacific)?.[1]).toBe('2026-12-14T19:50:15.000Z');
    // The local carrier's first scans, in Cainiao's words.
    expect(times('IT', [
      scan('2026-07-10T17:00:00Z', 'Package arrived at facility of the local delivery company'),
      scan('2026-07-10T15:06:00Z', 'First parcel scan along Example Post’s logistic network'),
    ])).toEqual(['2026-07-10T15:00:00.000Z', '2026-07-10T13:06:00.000Z']);
    // A destination of several clocks lends only the clock of a scan placed
    // there, as a guess, and none from outside it.
    expect(times('US', [
      scan('2026-10-03T16:01:13Z', 'In transit', 'Example City, FL'),
      scan('2026-10-01T21:26:36Z', 'Leaving customs'),
      scan('2026-09-30T08:00:00Z', 'In transit', 'Example City, China'),
    ])).toEqual(['2026-10-03T20:01:13.000Z', '2026-10-02T01:26:36.000Z', '2026-09-30T00:00:00.000Z']);
  });

  it('reads the seller\'s step Cainiao relays on China time, which as labeled comes after it is first returned', () => {
    const reply = parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'FR', states: [
      { date: '2026-07-01T18:00:00Z', status: 'Pending shipping by the seller', carrier: 0 },
    ] }, number, identity());
    expect(reply.events?.map((scan) => scan.time)).toEqual(['2026-07-01T10:00:00.000Z']);
    expect(reply.last_update).toBe('2026-07-01T10:00:00.000Z');
  });

  it('reads Cainiao\'s transit hub steps on a parcel to Europe on Central European time', () => {
    // AliExpress's feed states them +01:00 in winter and +02:00 in summer; its plain arrival in a
    // transit country it states on UTC too, so that one keeps the label.
    const states = [
      { date: '2026-11-10T05:12:40Z', status: 'Depart from transit country or district', carrier: 0 },
      { date: '2026-11-09T22:31:05Z', status: 'Parcel outbound from transit facility', carrier: 0 },
      { date: '2026-11-09T09:15:00Z', status: 'Arrive at  transit country or district', carrier: 0 },
      { date: '2026-11-09T04:02:51Z', status: 'Arrive at transit country or facility', carrier: 0 },
      { date: '2026-07-09T04:02:51Z', status: 'Arrive at transit country or facility', carrier: 0 },
    ];
    const times = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode, states }, number,
      identity()).events?.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis]);
    expect(times('ES')).toEqual([
      ['2026-11-10T04:12:40.000Z', 'Europe/Paris', 'carrier'],
      ['2026-11-09T21:31:05.000Z', 'Europe/Paris', 'carrier'],
      ['2026-11-09T09:15:00.000Z', 'UTC', 'label'],
      ['2026-11-09T03:02:51.000Z', 'Europe/Paris', 'carrier'],
      ['2026-07-09T02:02:51.000Z', 'Europe/Paris', 'carrier'],
    ]);
    expect(times('MX')?.map(([, zone]) => zone)).toEqual(['UTC', 'UTC', 'UTC', 'UTC', 'UTC']);
  });

  it('reads Cainiao\'s linehaul office on Central European time for Europe, else with import customs on the destination\'s main clock', () => {
    // AliExpress's feed states both at Brasília's offset on parcels to Brazil and at Mexico City's on
    // parcels to Mexico; the linehaul office at the European hub's on parcels to the UK and Portugal.
    const states = [
      { date: '2026-11-13T17:07:00Z', status: 'Arrived at linehaul office', carrier: 0 },
      { date: '2026-11-11T03:28:47Z', status: 'Import clearance start', carrier: 0 },
      { date: '2026-11-10T08:29:00Z', status: 'Left from departure country/region', carrier: 0 },
    ];
    const times = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode, states }, number,
      identity()).events?.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis]);
    expect(times('BR')).toEqual([
      ['2026-11-13T20:07:00.000Z', 'America/Sao_Paulo', 'destination'],
      ['2026-11-11T06:28:47.000Z', 'America/Sao_Paulo', 'destination'],
      ['2026-11-10T00:29:00.000Z', 'Asia/Shanghai', 'carrier'],
    ]);
    expect(times('MX')?.slice(0, 2).map(([, zone]) => zone)).toEqual(['America/Mexico_City', 'America/Mexico_City']);
    expect(times('GB')?.slice(0, 2)).toEqual([
      ['2026-11-13T16:07:00.000Z', 'Europe/Paris', 'carrier'],
      ['2026-11-11T03:28:47.000Z', 'Europe/London', 'destination'],
    ]);
    expect(times('PT')?.[0]?.[1]).toBe('Europe/Paris');
    // The US's import customs is on its port of entry's clock, which no rule gives: AliExpress's feed stated a start
    // -05:00 that the UTC label put five hours early. With nothing placed in the US, each keeps its wall clock.
    expect(parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'US', states }, number, identity()).events?.slice(0, 2)
      .map((scan) => [scan.time, scan.local_time])).toEqual([
      [undefined, '2026-11-13T17:07:00.000'],
      [undefined, '2026-11-11T03:28:47.000'],
    ]);
  });

  it('reads Cainiao\'s scans in the words its tracker shows today on the clocks of their older words', () => {
    // ParcelsApp gives some parcels' scans in one set of words and others' in the other, at the same digits.
    const times = (destinationCode: string, words: readonly string[]) => parseParcelsAppResponse({ carriers: ['Cainiao'], originCode: 'CN', destinationCode,
      states: words.map((status, at) => ({ date: `2026-11-${20 - at}T09:20:31Z`, status, carrier: 0 })) }, number, identity())
      .events?.map((scan) => [scan.time?.slice(11, 16), scan.time_zone]);
    const older = ['Item delivered', 'Left destination country/region sorting center', 'At destination country/region sorting center', 'Leaving customs',
      'Import clearance start', 'Left from departure country/region', 'Export clearance success', 'Outbound in sorting center', 'Inbound in sorting center'];
    const today = ['Package delivered', 'Departed from destination country/region sorting center', 'Arrived at destination country/region sorting center',
      'Departed from customs', 'Import customs clearance started', 'Departed from departure country/region', 'Export customs clearance complete',
      'Departed from sorting center', 'Processing at sorting center'];
    const china = ['01:20', 'Asia/Shanghai'];
    for (const words of [older, today]) {
      // Brazil has several clocks: its customs are on the main one, and a last-mile scan without a place keeps its wall clock.
      const [wall, brasilia] = [[undefined, undefined], ['12:20', 'America/Sao_Paulo']];
      expect(times('BR', words)).toEqual([wall, wall, wall, brasilia, brasilia, china, china, china, china]);
      const madrid = ['08:20', 'Europe/Madrid'];
      expect(times('ES', words)).toEqual([madrid, madrid, madrid, madrid, madrid, china, china, china, china]);
      // The UK's last mile keeps its UTC digits; Australia's import customs open on China's clock.
      expect(times('GB', words)?.slice(0, 3)).toEqual([['09:20', 'UTC'], ['09:20', 'UTC'], ['09:20', 'UTC']]);
      expect(times('NZ', words)?.slice(3, 6)).toEqual([['20:20', 'Pacific/Auckland'], china, china]);
    }
    // Its transit hub's steps: Central European time for Europe, else the destination's for the arrival and the leaving alone.
    const hub = ['Handed over from linehaul office', 'Awaiting for transit to final delivery office', 'Departed from transit country/region',
      'Leaving transit country/region', 'Arrived in transit country/region'];
    for (const country of ['ES', 'PT', 'GB']) expect(times(country, hub)).toEqual(hub.map(() => ['08:20', 'Europe/Paris']));
    expect(times('MX', hub)).toEqual([['09:20', 'UTC'], ['09:20', 'UTC'], ['09:20', 'UTC'], ['15:20', 'America/Mexico_City'], ['15:20', 'America/Mexico_City']]);
  });

  it('dates Cainiao\'s US import customs on the clock of the network\'s scan placed in the US', () => {
    const states = [
      { date: '2026-11-13T06:10:00Z', status: 'Arrived at destination country/region sorting center', carrier: 0,
        location: 'Example City, NJ 07000' },
      { date: '2026-11-10T02:15:00Z', status: 'Import clearance start', carrier: 0 },
      { date: '2026-11-10T09:30:00Z', status: 'Export customs clearance complete', carrier: 0 },
    ];
    expect(parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'US', states }, number, identity()).events
      ?.find((scan) => scan.description === 'Import clearance start')).toMatchObject({
      time: '2026-11-10T07:15:00.000Z', time_zone: 'America/New_York',
    });
  });

  it('reads SEKO\'s rows of an OmniParcel parcel on the tracker\'s default clock, a fixed +10:00', () => {
    // A public sample's export hub in Canada: OmniParcel's default page shows it at 03:07 on 22 July, its UTC page at
    // 17:07 the day before.
    const states = [{ date: '2026-07-22T03:07:00Z', status: 'Processed Through Export Hub', carrier: 0,
      location: 'RICKMOND, BRITISH COLUMBIA, CA' }];
    const read = (trackingNumber: string) => parseParcelsAppResponse({ carriers: ['SEKO Logistics'], destinationCode: 'AU', states },
      trackingNumber, identity(trackingNumber)).events?.[0];
    expect(read('GX155430071018191323')).toMatchObject({ time: '2026-07-21T17:07:00.000Z', time_zone: 'Australia/Brisbane' });
    // SEKO's own shipments keep its Chicago clock.
    expect(read('ABC1234567')?.time_zone).toBe('America/Chicago');
  });

  it('reads MailAmericas\' origin leg and Tax ID checks on the origin\'s clock, its scans in the destination on that one\'s', () => {
    // On a parcel to Colombia (2026-10-16), the Tax ID checks precede
    // ParcelsApp's first answer only on China's clock, and the scans there
    // match Cainiao's import customs on Colombia's.
    const states = [
      { date: '2026-07-12T08:00:00Z', status: 'Tax ID. Form received', carrier: 0 },
      { date: '2026-07-11T12:30:00Z', status: 'Delivery branch. Received at Distribution Branch', carrier: 0, location: 'Example Town' },
      { date: '2026-07-10T02:00:00Z', status: 'Destination customs. Released', carrier: 0, location: 'Colombia' },
      { date: '2026-07-09T04:45:00Z', status: 'Arrived at destination country. Delivered by Airline', carrier: 0 },
      { date: '2026-07-09T04:41:00Z', status: 'Arrived at linehaul office', carrier: 1 },
      { date: '2026-07-07T12:00:00Z', status: 'Transit to destination country. Flight', carrier: 0 },
      { date: '2026-07-06T14:00:00Z', status: 'Order created. Label printed', carrier: 0 },
    ];
    expect(parseParcelsAppResponse({ carriers: ['MailAmericas', 'Cainiao'], originCode: 'CN', destinationCode: 'CO', states }, number,
      identity()).events?.map((scan) => scan.time)).toEqual([
      '2026-07-12T00:00:00.000Z',
      '2026-07-11T17:30:00.000Z', // Colombia's clock, from the customs scan before it
      '2026-07-10T07:00:00.000Z',
      '2026-07-09T09:45:00.000Z', // from the customs scan after it
      '2026-07-09T09:41:00.000Z', // Cainiao's linehaul office, on the destination's clock as its import customs
      '2026-07-07T04:00:00.000Z',
      '2026-07-06T06:00:00.000Z',
    ]);
    // With no place around them, their wording places them: AliExpress's own receipt by the
    // local delivery company has the digits of "Container reception" at -05:00.
    const unplaced = [
      { date: '2026-07-10T05:55:00Z', status: 'Container reception', carrier: 0 },
      { date: '2026-07-10T02:02:00Z', status: 'Destination customs. Released', carrier: 0 },
    ];
    expect(parseParcelsAppResponse({ carriers: ['MailAmericas', 'Cainiao'], originCode: 'CN', destinationCode: 'CO', states: unplaced }, number,
      identity()).events?.map((scan) => scan.time)).toEqual(['2026-07-10T10:55:00.000Z', '2026-07-10T07:02:00.000Z']);
  });

  it("reads MailAmericas's parcels under Emirates Post's numbers on China's clock, and their change in Dubai on that one's", () => {
    const states = [
      { date: '2026-07-12T21:00:00Z', status: 'In transit to destination country. Flight', carrier: 1 },
      { date: '2026-07-12T21:00:00Z', status: 'Flight', carrier: 2 },
      { date: '2026-07-11T11:26:49Z', status: 'Arrived At Hub', carrier: 0, location: 'Dubai Hub' },
      { date: '2026-07-08T18:30:00Z', status: 'In transit to destination country. Transshipment - Transfer', carrier: 1 },
      { date: '2026-07-08T18:30:00Z', status: 'Transshipment - Transfer', carrier: 2 },
      { date: '2026-07-07T11:00:00Z', status: 'Flight', carrier: 2 },
      { date: '2026-07-06T12:12:02Z', status: 'In transit to the airport', carrier: 2 },
      { date: '2026-07-06T12:12:00Z', status: 'In transit to destination country. In transit to the airport', carrier: 1, location: 'HKM' },
      { date: '2026-07-04T17:05:09Z', status: 'Received at Origin Warehouse', carrier: 2 },
      { date: '2026-07-04T17:05:00Z', status: 'Origin warehouse. Received at Origin Warehouse', carrier: 1, location: 'HKM' },
      { date: '2026-07-02T17:06:00Z', status: 'Order created. Label generated', carrier: 1 },
    ];
    const own = 'LA123456785AE';
    const read = (rows: typeof states) => parseParcelsAppResponse({ carriers: ['Emirates Post', 'MailAmericas', 'Cainiao'], originCode: 'AE',
      destinationCode: 'DZ', states: rows }, own, identity(own)).events?.map((scan) => `${scan.time} ${scan.description}`);
    // Cainiao's copy of a MailAmericas row, without its leg, is not read beside it, at its second or some seconds later.
    expect(read(states)).toEqual([
      '2026-07-12T13:00:00.000Z In transit to destination country. Flight', '2026-07-11T07:26:49.000Z Arrived At Hub',
      '2026-07-08T14:30:00.000Z In transit to destination country. Transshipment - Transfer', '2026-07-07T03:00:00.000Z Flight',
      '2026-07-06T04:12:00.000Z In transit to destination country. In transit to the airport',
      '2026-07-04T09:05:00.000Z Origin warehouse. Received at Origin Warehouse', '2026-07-02T09:06:00.000Z Order created. Label generated',
    ]);
    // Alone, the copies are read, on the same clocks.
    expect(read(states.filter(({ carrier }) => carrier === 2))).toEqual([
      '2026-07-12T13:00:00.000Z Flight', '2026-07-08T14:30:00.000Z Transshipment - Transfer', '2026-07-07T03:00:00.000Z Flight',
      '2026-07-06T04:12:02.000Z In transit to the airport', '2026-07-04T09:05:09.000Z Received at Origin Warehouse',
    ]);
  });

  it('stages MailAmericas\' Spanish hand-overs as transit and its finished process as the delivery', () => {
    const states = [
      { date: '2026-07-14T15:00:00Z', status: 'Proceso finalizado. Entregado', carrier: 0, location: 'Example Town' },
      { date: '2026-07-11T12:30:00Z', status: 'Recepción correo de destino. Entregado a Distribuidor', carrier: 0, location: 'Example Town' },
      { date: '2026-07-09T04:45:00Z', status: 'Arribado a país destino. Entregado por Aerolínea', carrier: 0, location: 'Example Town' },
    ];
    expect(parseParcelsAppResponse({ carriers: ['MailAmericas'], destinationCode: 'CO', states }, number, identity())
      .events?.map((scan) => scan.stage)).toEqual(['delivered', 'in_transit', 'in_transit']);
  });

  it("stages MailAmericas' English label, warehouses and branch as its map does, and leaves its buyer checks out", () => {
    const states = [
      { date: '2026-07-14T15:00:00Z', status: 'Delivery office. Received at Branch', carrier: 0, location: 'Example Town' },
      { date: '2026-07-12T12:30:00Z', status: 'WI – Intermediate Warehouse. Package reception at Intermediate Warehouse', carrier: 0 },
      { date: '2026-07-12T10:30:00Z', status: 'WI – Intermediate Warehouse. Package received at Intermediate Warehouse', carrier: 0 },
      { date: '2026-07-12T04:45:00Z', status: 'WI – Intermediate Warehouse. Container received', carrier: 0 },
      { date: '2026-07-03T04:00:00Z', status: 'Origin warehouse. Received at Origin Warehouse', carrier: 0, location: 'HKM' },
      { date: '2026-07-01T04:00:00Z', status: 'Order created. Label generated', carrier: 0 },
    ];
    expect(parseParcelsAppResponse({ carriers: ['MailAmericas'], destinationCode: 'CO', states }, number, identity())
      .events?.map((scan) => scan.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered']);
    const answer = (description: string) => statusMapAnswer({ carrier: 'unknown', providerCode: null, description });
    expect(answer('Order created. Label generated')).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(answer('Origin warehouse. Received at Origin Warehouse')).toEqual({ kind: 'mapped', stage: 'accepted' });
    for (const check of ['Buyer info. Tax ID OK', 'Buyer info. TN Validation OK']) expect(answer(check)).toMatchObject({ kind: 'intentional_gap' });
  });

  it("leaves Alibaba.com's pointer to the recipient's details on its site without a stage", () => {
    for (const pointer of ['You can view the recipient information in the "Waybill Data" section on the official website.', '在官网“运单资料”，可查看签收人信息']) {
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: pointer }), pointer)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/not a scan/) });
    }
  });

  it('reads a town of the state a country\'s code also names in that state, not the country', () => {
    const times = (location: string) => parseParcelsAppResponse({ carriers: ['Example Courier'], states: [
      { date: '2026-07-10T12:00:00Z', status: 'In transit', carrier: 0, location },
    ] }, number, identity()).events?.map((scan) => scan.time ?? scan.local_time);
    // Its state dates only the scans of carriers on local clocks: this one keeps its wall clock.
    expect(times('Denver, CO')).toEqual(['2026-07-10T12:00:00.000']);
    expect(times('Example Town, Colombia')).toEqual(['2026-07-10T17:00:00.000Z']);
  });

  it('reads EcoScooting\'s last mile in Portugal for a "CNPRT" reference, otherwise in Spain', () => {
    // EcoScooting's own instants (2026-10-11): its China leg on China time, its
    // order and Spanish sorting center on Madrid's, its last mile on the
    // destination's.
    const times = (trackingNumber: string) => parseParcelsAppResponse({ carriers: ['EcoScooting'], states: [
      { date: '2026-07-10T09:00:00Z', status: 'Out for Delivery. Your shipment is out for delivery', carrier: 0 },
      { date: '2026-07-08T09:00:00Z', status: 'Sorting Center Inbound. Your shipment has arrived at sorting center', carrier: 0 },
      { date: '2026-07-01T09:00:00Z', status: 'Shipment is in transit to Cainiao Express', carrier: 0 },
    ] }, trackingNumber, identity(trackingNumber)).events?.map((scan) => scan.time);
    const reference = 'CNPRT00000000000000000001';
    expect(times(reference)).toEqual(['2026-07-10T08:00:00.000Z', '2026-07-08T07:00:00.000Z', '2026-07-01T01:00:00.000Z']);
    expect(times(number)).toEqual(['2026-07-10T07:00:00.000Z', '2026-07-08T07:00:00.000Z', '2026-07-01T01:00:00.000Z']);
    // The reference's country dates the scans; the result reports only a destination the reply names.
    expect(parseParcelsAppResponse({ carriers: ['EcoScooting'], states: [
      { date: '2026-07-10T09:00:00Z', status: 'Out for Delivery. Your shipment is out for delivery', carrier: 0 },
    ] }, reference, identity(reference)).destination_country).toBeUndefined();
    const page = identity(reference).replace('</table>', `</table><ul class="events">${
      carrierRow('10 Jul 2026', '09:00', 'Out for Delivery. Your shipment is out for delivery', 'EcoScooting')}</ul>`);
    expect(parseParcelsAppHtml(page, reference).events?.[0]?.time).toBe('2026-07-10T08:00:00.000Z');
  });

  it('gives copies of a GOFO scan with an offset of its own that instant', () => {
    // Live shape (2026-10-10): GOFO France's own offsets, and other carriers'
    // copies of the same scan with its digits labeled UTC.
    const result = parseParcelsAppResponse({ carriers: ['GoFo Express', 'YTO Express', 'Cirro Parcel France', 'EQuick China'], states: [
      { date: '2026-06-18T12:08:37+00:00', status: 'Delivered by Mailbox', carrier: 1, location: 'EXAMPLE CITY,EXAMPLE REGION' },
      { date: '2026-06-18T12:08:37+00:00', status: 'Delivered by Mailbox', carrier: 2, location: 'EXAMPLE CITY,EXAMPLE REGION' },
      { date: '2026-06-18T12:08:37+00:00', status: 'Delivered by Mailbox', carrier: 3, location: 'EXAMPLE CITY,EXAMPLE REGION' },
      { date: '2026-06-18T12:08:37+02:00', status: 'Delivered by Mailbox', carrier: 0, location: 'EXAMPLE CITY,EXAMPLE REGION' },
      { date: '2026-01-15T10:35:08+01:00', status: 'Arrived at sorting center', carrier: 0, location: 'EXAMPLE CITY' },
      { date: '2026-01-15T10:35:08+00:00', status: 'Arrived at sorting center', carrier: 3, location: 'EXAMPLE CITY' },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-06-18T10:08:37.000Z', '2026-01-15T09:35:08.000Z']);
    expect(result.undated_event_count).toBeUndefined();
  });

  it('reads a state\'s code on a parcel bound for the US on that state\'s clock after scans in China', () => {
    const hub = (destinationCode?: string) => parseParcelsAppResponse({
      carriers: ['GoFo Express', 'Yun Express'], originCode: 'CN', ...(destinationCode ? { destinationCode } : {}), states: [
        { date: '2026-11-08T16:22:13Z', status: 'Arrived at GOFO Regional Hub', carrier: 0, location: 'EXAMPLE, CA' },
        { date: '2026-11-03T20:46:41Z', status: 'Clearence processing completed - Export', carrier: 1, location: 'Guangdong Sheng, People\'s Republic of China' },
      ],
    }, number, identity()).events?.find((event) => event.description === 'Arrived at GOFO Regional Hub')?.time;
    // GOFO's own tracker dates the scan at 00:22:13 UTC, Pacific time.
    expect(hub('US')).toBe('2026-11-09T00:22:13.000Z');
    // With no destination, a code beside a scan in China can be a country's: it keeps its label.
    expect(hub()).toBe('2026-11-08T16:22:13.000Z');
  });

  it('reads USPS\'s California scans beside a ZIP code of California on Pacific time on a parcel leaving the US', () => {
    const times = (destinationCode?: string) => parseParcelsAppResponse({
      carriers: ['USPS'], originCode: 'US', ...(destinationCode ? { destinationCode } : {}), states: [
        { date: '2026-11-01T07:51:00Z', status: 'Departed', carrier: 0, location: 'Sydney, AUSTRALIA' },
        { date: '2026-10-28T10:10:00Z', status: 'Arrived at USPS Facility', carrier: 0, location: 'EXAMPLE CITY CA DISTRIBUTION CENTER' },
        { date: '2026-10-26T18:05:00Z', status: 'Arrived Shipping Partner Facility', carrier: 0, location: 'EXAMPLE TOWN, CA 90001' },
      ],
    }, number, identity()).events?.slice(1).map((event) => [event.time, event.time_zone]);
    // CA is Canada's code too; the ZIP code places it in California, not on the relayed Sydney scan's clock.
    for (const destination of ['AU', undefined, 'US']) {
      expect(times(destination), String(destination)).toEqual([
        ['2026-10-28T17:10:00.000Z', 'America/Los_Angeles'],
        ['2026-10-27T01:05:00.000Z', 'America/Los_Angeles'],
      ]);
    }
  });

  it('reads a state code the reply\'s own origin or destination names as that country\'s', () => {
    const read = (originCode: string, destinationCode: string, foreign: string, later = foreign) => parseParcelsAppResponse({
      carriers: ['UPS'], originCode, destinationCode, states: originCode === 'US' ? [
        { date: '2026-11-04T10:12:00Z', status: 'Delivered', carrier: 0, location: foreign },
        { date: '2026-11-02T22:00:00Z', status: 'Departed from Facility', carrier: 0, location: 'Louisville, KY, United States' },
      ] : [
        { date: '2026-11-05T10:12:00Z', status: 'Delivered', carrier: 0, location: later },
        { date: '2026-11-04T08:40:00Z', status: 'Arrival Scan', carrier: 0, location: 'Louisville, KY, United States' },
        { date: '2026-11-02T08:40:00Z', status: 'Origin Scan', carrier: 0, location: foreign },
      ],
    }, number, identity()).events?.filter((scan) => scan.description !== 'Arrival Scan' && scan.description !== 'Departed from Facility')
      .map((scan) => [scan.time, scan.time_zone]);
    // UPS's "City, CC": Tunisia's code is Tennessee's too.
    expect(read('US', 'TN', 'Tunis, TN')).toEqual([['2026-11-04T09:12:00.000Z', 'Africa/Tunis']]);
    // Morocco's is Massachusetts's; its offset is the time zone data's to give.
    expect(read('US', 'MA', 'Casablanca, MA')?.map(([, zone]) => zone)).toEqual(['Africa/Casablanca']);
    // Sent from Morocco, the code is Morocco's before the first scan in the US and Massachusetts's after it.
    expect(read('MA', 'US', 'Casablanca, MA', 'Example City, MA')?.map(([, zone]) => zone)).toEqual(['America/New_York', 'Africa/Casablanca']);
    expect(read('US', 'DE', 'Example City, DE')).toEqual([['2026-11-04T09:12:00.000Z', 'Europe/Berlin']]);
    // Indonesia's is Idaho's after the first scan in the US, not before it: Indonesia's three clocks leave that scan its label.
    expect(read('ID', 'US', 'Jakarta, ID', 'Example City, ID')).toEqual([
      ['2026-11-05T17:12:00.000Z', 'America/Boise'], ['2026-11-02T08:40:00.000Z', 'UTC'],
    ]);
    // Australia's "WA" and "NT" on a parcel bound for Australia, with no scan in North America.
    const delivered = (carrier: string, location: string) => parseParcelsAppResponse({ carriers: [carrier], originCode: 'CN', destinationCode: 'AU', states: [
      { date: '2026-11-05T10:12:00Z', status: 'Delivered', carrier: 0, location },
      { date: '2026-11-02T08:40:00Z', status: 'Departed from sorting center', carrier: 0, location: 'Shenzhen' },
    ] }, number, identity()).events?.map((scan) => [scan.time, scan.time_zone]);
    expect(delivered('Cainiao', 'Example Town, NT')?.[0]).toEqual(['2026-11-05T00:42:00.000Z', 'Australia/Darwin']);
    expect(delivered('Cainiao', 'Example Town WA 6000')?.[0]).toEqual(['2026-11-05T02:12:00.000Z', 'Australia/Perth']);
    expect(delivered('4PX Express', 'Example Town WA')?.[1]?.[1] ?? '').not.toMatch(/^America\//);
  });

  it('reads EMS\'s last mile at a postcode on the destination\'s clock, not the export office\'s', () => {
    const times = new Map(parseParcelsAppResponse({ carriers: ['EMS'], originCode: 'CN', destinationCode: 'FR', states: [
      { date: '2026-11-06T14:20:00+00:00', status: 'Delivered', carrier: 0, location: '75001' },
      { date: '2026-11-06T09:00:00+00:00', status: 'Out for delivery', carrier: 0, location: '75001' },
      { date: '2026-11-06T06:00:00+00:00', status: 'Departed from destination import office', carrier: 0, location: 'Example City' },
      { date: '2026-11-03T23:40:00+00:00', status: 'Departed from export office', carrier: 0, location: 'EXAMPLE OFFICE' },
    ] }, number, identity()).events?.map((scan) => [scan.description, [scan.time, scan.time_zone]]));
    expect(times.get('Delivered')).toEqual(['2026-11-06T13:20:00.000Z', 'Europe/Paris']);
    expect(times.get('Out for delivery')).toEqual(['2026-11-06T08:00:00.000Z', 'Europe/Paris']);
    expect(times.get('Departed from export office')).toEqual(['2026-11-03T15:40:00.000Z', 'Asia/Shanghai']);
  });

  it('gives YunExpress\'s unplaced copy of a partner scan at the same second that scan\'s clock', () => {
    // Live shape: YunExpress relays GOFO's scans in its own words with no place, at GOFO's
    // Central digits; GOFO's own instants are five hours after the label.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const states = (partner: number, relay: number) => [
      scan('2026-10-27T04:10:52Z', 'In Transit', relay),
      scan('2026-10-27T04:10:52Z', 'In Transit to Next Facility', partner),
      scan('2026-10-24T04:11:36Z', 'In Transit', relay),
      scan('2026-10-24T04:11:36Z', 'In Transit to Next Facility', partner, 'Austin, TX'),
      scan('2026-10-23T14:37:00Z', 'In Transit', relay),
      scan('2026-10-23T14:37:00Z', 'Arrived at GOFO Regional Hub', partner, 'Example City, TX'),
      scan('2026-10-18T03:47:04Z', 'Shipment is in transit to carrier', relay),
    ];
    for (const carriers of [['Yun Express', 'GoFo Express'], ['GoFo Express', 'Yun Express']]) {
      const [partner, relay] = carriers[0] === 'Yun Express' ? [1, 0] : [0, 1];
      const result = parseParcelsAppResponse({ carriers, states: states(partner, relay) }, number, identity());
      expect(result.events?.map((event) => [event.time, event.description]).sort(), carriers.join()).toEqual([
        ['2026-10-27T09:10:52.000Z', 'In Transit to Next Facility'],
        ['2026-10-27T09:10:52.000Z', 'In Transit'],
        ['2026-10-24T09:11:36.000Z', 'In Transit to Next Facility'],
        ['2026-10-24T09:11:36.000Z', 'In Transit'],
        ['2026-10-23T19:37:00.000Z', 'Arrived at GOFO Regional Hub'],
        // A second of :00 can be a minute-only clock's, and a row with no twin keeps its label.
        ['2026-10-23T14:37:00.000Z', 'In Transit'],
        ['2026-10-18T03:47:04.000Z', 'Shipment is in transit to carrier'],
      ].sort());
    }
    // Its copy placed only in a country of several clocks takes the partner's clock too.
    const label = parseParcelsAppResponse({ carriers: ['GoFo Express', 'Yun Express'], destinationCode: 'US', states: [
      scan('2026-10-31T08:53:20Z', 'Shipping Label Created', 0),
      scan('2026-10-31T08:53:20Z', 'Shipping Label Created', 1, 'United States of America'),
    ] }, number, identity());
    expect(label.events?.map((event) => event.time)).toEqual(['2026-10-31T15:53:20.000Z']);
    // Another network's unplaced row keeps its label.
    expect(parseParcelsAppResponse({ carriers: ['Example Parcel Line', 'GoFo Express'], states: states(1, 0) }, number, identity())
      .events?.find((event) => event.description === 'In Transit')?.time).not.toBe('2026-10-27T09:10:52.000Z');
  });

  it('reads YunExpress\'s scans at a place in a US state or a Canadian province on that place\'s clock', () => {
    // Live shape: its copies of USPS's scans name USPS's facility, at USPS's Central digits to the
    // second, and its own scans a town, its state and the country's code with spaces alone.
    const scan = (date: string, status: string, carrier: number, location: string) => ({ date, status, carrier, location });
    const read = (destinationCode: string, ...states: ReturnType<typeof scan>[]) => parseParcelsAppResponse({
      carriers: ['Yun Express', 'USPS'], originCode: 'CN', destinationCode, states,
    }, number, identity()).events?.map((event) => [event.description, event.time, event.time_zone]);
    expect(read('US',
      scan('2026-11-20T14:23:33Z', 'Departed USPS Regional Facility', 0, 'EXAMPLE CITY TX DISTRIBUTION CENTER'),
      scan('2026-11-17T09:10:12Z', 'Start Customs Clearence', 0, 'EXAMPLE CITY TEXAS US'),
      scan('2026-11-16T11:02:40Z', 'Arrived at the origin international airport', 0, 'Example City, People\'s Republic of China'),
    )).toEqual([
      ['Departed USPS Regional Facility', '2026-11-20T20:23:33.000Z', 'America/Chicago'],
      ['Start Customs Clearence', '2026-11-17T15:10:12.000Z', 'America/Chicago'],
      ['Arrived at the origin international airport', '2026-11-16T03:02:40.000Z', 'Asia/Shanghai'],
    ]);
    // "CA" after the province is Canada.
    expect(read('CA', scan('2026-11-17T09:10:12Z', 'Start Customs Clearence', 0, 'EXAMPLE TOWN ON CA'))?.[0]?.slice(1))
      .toEqual(['2026-11-17T14:10:12.000Z', 'America/Toronto']);
    // Another country's code places nothing.
    expect(read('US', scan('2026-11-17T09:10:12Z', 'Start Customs Clearence', 0, 'EXAMPLE TOWN NORTH SAXONY DE'))?.[0]?.[2]).not.toMatch(/^America\//);
    // Its scans with no place at the airport the flight lands at are on its placed clearance's clock.
    const airport = (clearance: string) => [
      scan('2026-11-19T01:36:00Z', 'Delivered to local carrier', 0, ''),
      scan('2026-11-18T18:50:00Z', 'International flight has arrived', 0, ''),
      scan('2026-11-18T18:46:00Z', 'Collected at Cargo Terminal', 0, ''),
      scan('2026-11-18T09:03:00Z', 'Customs released - Import', 0, ''),
      scan('2026-11-17T20:12:12Z', 'Start Customs Clearence', 0, clearance),
      scan('2026-11-16T00:54:21Z', 'Arrived at the origin international airport', 0, 'Example City, People\'s Republic of China'),
    ];
    expect(read('US', ...airport('EXAMPLE CITY TEXAS US'))?.map(([, time, zone]) => [time, zone])).toEqual([
      ['2026-11-19T07:36:00.000Z', 'America/Chicago'],
      ['2026-11-19T00:50:00.000Z', 'America/Chicago'],
      ['2026-11-19T00:46:00.000Z', 'America/Chicago'],
      ['2026-11-18T15:03:00.000Z', 'America/Chicago'],
      ['2026-11-18T02:12:12.000Z', 'America/Chicago'],
      ['2026-11-15T16:54:21.000Z', 'Asia/Shanghai'],
    ]);
    // Without a placed clearance they keep their label.
    expect(read('US', ...airport(''))?.slice(0, 4).map(([, , zone]) => zone)).toEqual(['UTC', 'UTC', 'UTC', 'UTC']);
  });

  it("reads YunExpress's copies of Royal Mail's scans at Royal Mail's facilities on the UK's clock for a parcel bound there", () => {
    // Live shape: the facility's bare name with its kind last, which read as a country's code put a delivery office
    // ("DO") in the Dominican Republic, four hours after YunExpress's own row, and a mail centre ("MC") in Monaco.
    const zones = (destinationCode: string, ...places: string[]) => parseParcelsAppResponse({
      carriers: ['YunExpress'], originCode: 'CN', destinationCode, states: [
        ...places.map((location, at) => ({ date: `2026-07-07T07:3${at}:36Z`, status: 'Indoor Sorting - Ready For Delivery', carrier: 0, location })),
        { date: '2026-07-01T11:02:40Z', status: 'Arrived at the origin international airport', carrier: 0, location: 'Example City, People\'s Republic of China' },
      ],
    }, number, identity()).events?.slice(0, places.length).map((event) => [event.time, event.time_zone, event.time_zone_basis]);
    expect(zones('GB', 'Exampleton DO', 'Exampleton MC', 'Example Returns DC', 'Exampleton Mail Centre')).toEqual([
      ['2026-07-07T06:33:36.000Z', 'Europe/London', 'place'], ['2026-07-07T06:32:36.000Z', 'Europe/London', 'place'],
      ['2026-07-07T06:31:36.000Z', 'Europe/London', 'place'], ['2026-07-07T06:30:36.000Z', 'Europe/London', 'place'],
    ]);
    // Bound elsewhere, the same letters are not Royal Mail's.
    expect(zones('DO', 'Exampleton DO')?.[0]?.[1]).toBe('America/Santo_Domingo');
  });

  it('reads YunExpress\'s origin facility arrival as the acceptance when no pick-up came before it, as its own adapter does', () => {
    const cn = 'Example City, People\'s Republic of China';
    const stages = (...first: { date: string; status: string; carrier: number; location?: string }[]) => parseParcelsAppResponse({
      carriers: ['Yun Express', 'USPS'], originCode: 'CN', destinationCode: 'US', states: [
        { date: '2026-11-15T10:00:23Z', status: 'Departed from sort facility', carrier: 0, location: cn },
        { date: '2026-11-14T01:36:30Z', status: 'Arrived at origin facility', carrier: 0, location: cn },
        ...first,
      ],
    }, number, identity()).events?.map((event) => [event.description, event.stage]);
    expect(stages({ date: '2026-11-13T21:28:00Z', status: 'Shipping Label Created', carrier: 0 })).toEqual([
      ['Departed from sort facility', 'in_transit'], ['Arrived at origin facility', 'accepted'], ['Shipping Label Created', 'registered'],
    ]);
    expect(stages({ date: '2026-11-13T15:30:21Z', status: 'Shipment picked up', carrier: 0, location: cn })).toEqual([
      ['Departed from sort facility', 'in_transit'], ['Arrived at origin facility', 'in_transit'], ['Shipment picked up', 'accepted'],
    ]);
  });

  it('reads YunExpress\'s scans in Australia on the clock of its scans at a town there, and in China on China\'s', () => {
    // Live shape: the town, its state and the country's code with spaces alone, and the rest of the
    // destination's leg at the country alone or no place, all at that town's digits; its copy of
    // Australia Post's receipt came at Australia Post's own digits.
    const scan = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const town = 'Brisbane Queensland Au';
    const states = (destinationTown: string) => [
      scan('2026-11-08T08:21:00Z', 'Received by Australia Post for transportation to processing ', 'Australia'),
      scan('2026-11-08T08:21:00Z', 'Delivered to local carrier', destinationTown),
      scan('2026-11-08T07:21:00Z', 'Arrived at sort facility'),
      scan('2026-11-06T12:34:00Z', 'International flight has arrived', 'Australia'),
      scan('2026-11-06T07:31:00Z', 'Clearance processing completed - Import', town),
      scan('2026-11-06T06:31:00Z', 'Start Customs Clearence', town),
      scan('2026-11-06T00:26:00Z', 'International flight has departed'),
      scan('2026-11-05T16:07:31Z', 'Arrived at the origin international airport', 'Example City, People\'s Republic of China'),
    ];
    const read = (destinationTown: string) => parseParcelsAppResponse({ carriers: ['Yun Express'], originCode: 'CN', destinationCode: 'AU',
      states: states(destinationTown) }, number, identity()).events?.map((event) => [event.description, event.time, event.time_zone]);
    expect(read(town)).toEqual([
      ['Received by Australia Post for transportation to processing', '2026-11-07T22:21:00.000Z', 'Australia/Brisbane'],
      ['Delivered to local carrier', '2026-11-07T22:21:00.000Z', 'Australia/Brisbane'],
      ['Arrived at sort facility', '2026-11-07T21:21:00.000Z', 'Australia/Brisbane'],
      ['International flight has arrived', '2026-11-06T02:34:00.000Z', 'Australia/Brisbane'],
      ['Clearance processing completed - Import', '2026-11-05T21:31:00.000Z', 'Australia/Brisbane'],
      ['Start Customs Clearence', '2026-11-05T20:31:00.000Z', 'Australia/Brisbane'],
      // On China's leg, a scan with no place is on China's clock, as YunExpress's own adapter reads it.
      ['International flight has departed', '2026-11-05T16:26:00.000Z', 'Asia/Shanghai'],
      ['Arrived at the origin international airport', '2026-11-05T08:07:31.000Z', 'Asia/Shanghai'],
    ]);
    // Its export clearance and flight out from Hong Kong, unplaced, are on Hong Kong's clock.
    expect(parseParcelsAppResponse({ carriers: ['Yun Express'], destinationCode: 'US', states: [
      scan('2026-11-17T08:48:01Z', 'Departed from AIRPORT'),
      scan('2026-11-17T07:46:11Z', 'Clearance processing completed - Export'),
      scan('2026-11-14T23:09:18Z', 'Arrived at the origin international airport', 'HONG KONG, HK'),
    ] }, number, identity()).events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-11-17T00:48:01.000Z', 'Asia/Hong_Kong'], ['2026-11-16T23:46:11.000Z', 'Asia/Hong_Kong'],
      ['2026-11-14T15:09:18.000Z', 'Asia/Hong_Kong'],
    ]);
    // With no scan placed in China, it keeps its label.
    expect(parseParcelsAppResponse({ carriers: ['Yun Express'], states: states(town).slice(0, -1) }, number, identity())
      .events?.find((event) => event.description === 'International flight has departed')?.time_zone).toBe('UTC');
    // Towns on two clocks give the rest none.
    const split = read('Perth Western Australia Au');
    expect(split?.find(([description]) => description === 'Arrived at sort facility')?.[2]).toBe('UTC');
    expect(split?.find(([description]) => description === 'Delivered to local carrier')?.[2]).toBe('Australia/Perth');
    // Its export declaration in China reads as its own map reads it.
    expect(parseParcelsAppResponse({ carriers: ['Yun Express'], states: [
      scan('2026-11-05T10:07:37Z', 'The country of origin commences customs declaration.', 'Example City, People\'s Republic of China'),
    ] }, number, identity()).events?.[0]?.stage).toBe('in_transit');
  });

  it('reads 4PX\'s Spanish copies of GOFO\'s scans at the same second once, as GOFO\'s', () => {
    // Live shape: 4PX relays each GOFO scan in Spanish at GOFO's digits, with another scan's
    // place or none, and adds a scan of its own.
    const states = [
      { date: '2026-10-27T10:31:45Z', status: 'Delivered, PUDO.', carrier: 0, location: 'Example City, FL' },
      { date: '2026-10-27T10:31:45Z', status: 'Entregado, pudo.', carrier: 1, location: 'Example City' },
      { date: '2026-10-21T19:21:18Z', status: 'Arrived at GOFO Regional Hub', carrier: 0, location: 'Example Town, TX' },
      { date: '2026-10-21T19:21:18Z', status: 'Llegó al centro regional de gofo', carrier: 1, location: 'Example Town' },
      { date: '2026-10-21T09:22:38Z', status: 'Empacando el punto de operación', carrier: 1, location: 'USXXXA' },
      { date: '2026-10-21T03:29:19Z', status: 'Shipping Label Created', carrier: 0 },
      { date: '2026-10-21T03:29:19Z', status: 'Etiqueta de envío creada', carrier: 1 },
    ];
    const result = parseParcelsAppResponse({ carriers: ['GoFo Express', '4PX Express'], states }, number, identity());
    expect(result.events?.map((event) => [event.time, event.description, event.location])).toEqual([
      ['2026-10-27T14:31:45.000Z', 'Delivered, PUDO.', 'Example City, FL'],
      ['2026-10-22T00:21:18.000Z', 'Arrived at GOFO Regional Hub', 'Example Town, TX'],
      // 4PX's own scan keeps the clock its copies give its network.
      ['2026-10-21T13:22:38.000Z', 'Empacando el punto de operación', 'USXXXA'],
      ['2026-10-21T10:29:19.000Z', 'Shipping Label Created', undefined],
    ]);
    // 4PX's rows at the second of another network's stay.
    expect(parseParcelsAppResponse({ carriers: ['Example Parcel Line', '4PX Express'], states }, number, identity()).events
      ?.some((event) => event.description === 'Etiqueta de envío creada')).toBe(true);
    const departure = { ...states[6]!, status: 'Departed from facility', location: 'Shenzhen' };
    const separate = parseParcelsAppResponse({ carriers: ['GoFo Express', '4PX Express'],
      states: [{ ...states[5], location: 'Dallas, TX' }, departure] }, number, identity());
    expect(separate.events?.map(event => event.description)).toContain(departure.status);
    // Its Houston site code is Houston's place and clock.
    const site = states.map((state) => state.location === 'USXXXA' ? { ...state, location: 'USHOUA' } : state);
    expect(parseParcelsAppResponse({ carriers: ['GoFo Express', '4PX Express'], states: site }, number, identity()).events
      ?.find((event) => event.location === 'USHOUA')?.time).toBe('2026-10-21T14:22:38.000Z');
  });

  it('takes the offset of a Poland Post scan at a place as its instant, whatever zone routing passes', () => {
    // Poczta Polska's own tracker has the same digits and offset for its sender platform's
    // item data and its office scans, and none for a relay from abroad.
    const payload = { carriers: ['Example Line', 'Poland Post'], states: [
      { date: '2026-10-21T13:14:20Z', status: 'Parcel has been packed and is ready for outbound shipping', carrier: 0, location: 'China' },
      { date: '2026-10-20T11:11:00+02:00', status: 'Electronic shipment data received', carrier: 1, location: 'Electronic Sender' },
      { date: '2026-07-16T13:11:00+02:00', status: 'Przyjęta w kraju przeznaczenia', carrier: 1 },
      { date: '2026-07-14T14:25:00+02:00', status: 'Obsługa celna', carrier: 1, location: 'International Postal System' },
      { date: '2026-07-06T17:11:00+02:00', status: 'Nadanie przesyłki', carrier: 1, location: 'Placówka Pocztowa Example 1' },
    ] };
    for (const zone of [null, 'Asia/Shanghai']) {
      const times = parseParcelsAppResponse(payload, number, identity(), zone).events?.map((scan) => scan.time);
      expect([times?.[1], times?.[4]]).toEqual(['2026-10-20T09:11:00.000Z', '2026-07-06T15:11:00.000Z']);
    }
    // With no partner post to name a clock, the relays keep the reading they had: the label, or routing's zone.
    expect(parseParcelsAppResponse(payload, number, identity(), 'Asia/Shanghai').events?.slice(2, 4).map((scan) => scan.time))
      .toEqual(['2026-07-16T03:11:00.000Z', '2026-07-14T04:25:00.000Z']);
  });

  it('reads a scan at a labelled country or a posting postcode on that country\'s clock', () => {
    // La Poste's own tracker dates these scans at 13:34 and 09:12 UTC.
    const polish = 'LX123456785PL';
    const payload = { carriers: ['Poland Post'], destinationCode: 'FR', states: [
      { date: '2026-10-23T11:12:00Z', status: 'Your shipment is ready to leave the foreign territory.', carrier: 0, location: 'Country: Poland' },
      { date: '2026-10-22T15:34:32+02:00', status: 'Posting/collection', carrier: 0, location: 'Placówka Pocztowa Example 1' },
      { date: '2026-10-22T15:34:00Z', status: 'Your shipment has been deposited by the sender with postal partner.', carrier: 0, location: 'PL99999' },
    ] };
    expect(parseParcelsAppResponse(payload, polish, identity(polish)).events?.map((scan) => [scan.time, scan.location])).toEqual([
      ['2026-10-23T09:12:00.000Z', 'Poland'], ['2026-10-22T13:34:32.000Z', 'Placówka Pocztowa Example 1'], ['2026-10-22T13:34:00.000Z', 'Poland'],
    ]);
    // The same scans can come with La Poste's clock shifted into Poland's offset; no office's offset dates them.
    const [ready, posting, deposit] = payload.states;
    const shifted = { ...payload, states: [{ ...ready, date: '2026-10-23T13:12:00+02:00' }, posting, { ...deposit, date: '2026-10-22T17:34:00+02:00' }] };
    expect(parseParcelsAppResponse(shifted, polish, identity(polish)).events?.map((scan) => scan.time)).toEqual([
      '2026-10-23T09:12:00.000Z', '2026-10-22T13:34:32.000Z', '2026-10-22T13:34:00.000Z',
    ]);
  });

  it('reads Poland Post\'s relays of a partner post\'s scans as written, on that post\'s clock', () => {
    // A Latvian item to Poland: the relays carry Riga's wall clock under Poland's offset.
    const latvian = 'RR123456785LV';
    const payload = { carriers: ['Poland Post'], destinationCode: 'PL', states: [
      { date: '2026-10-22T10:05:00+02:00', status: 'Doręczono', carrier: 0, location: 'Placówka Pocztowa Example 1' },
      { date: '2026-10-21T08:30:00+02:00', status: 'Obsługa celna', carrier: 0, location: 'International Postal System' },
      { date: '2026-10-20T12:10:00+02:00', status: 'Wysłanie z kraju nadania', carrier: 0 },
    ] };
    for (const zone of [null, 'Europe/Riga']) {
      expect(parseParcelsAppResponse(payload, latvian, identity(latvian), zone).events?.map((scan) => scan.time))
        .toEqual(['2026-10-22T08:05:00.000Z', '2026-10-21T05:30:00.000Z', '2026-10-20T09:10:00.000Z']);
    }
  });

  it('leaves out a copy without a place that writes a placed scan\'s instant in UTC, in the same words in capitals', () => {
    const states = (copy: string) => [
      { date: '2026-12-14T07:25:00Z', status: 'Arrival at post office', location: 'Berkeley, CA, US', carrier: 0 },
      { date: copy, status: 'ARRIVAL AT POST OFFICE', carrier: 1 },
    ];
    const carriers = ['DHL eCommerce', 'Example Parcel Co'];
    expect(parseParcelsAppResponse({ carriers, states: states('2026-12-14T15:25:00Z') }, number, identity()).events
      ?.map(({ description, time }) => [description, time])).toEqual([['Arrival at post office', '2026-12-14T15:25:00.000Z']]);
    // Digits that are no other scan's instant are a scan of their own.
    expect(parseParcelsAppResponse({ carriers, states: states('2026-12-14T15:26:00Z') }, number, identity()).events).toHaveLength(2);
  });

  it("leaves out ParcelsApp's summary of a Russian Post delivery, on the delivery office's wall clock", () => {
    const domestic = '10009999999980';
    // Russian Post's own states come on Moscow's clock; the summary on the office's, here seven hours ahead of UTC.
    const delivery = { date: '2026-10-22T09:58:40+00:00', status: 'Вручение адресату почтальоном', carrier: 0, location: 'Example City, 000000' };
    const summary = { date: '2026-10-22T13:58:40+00:00', status: 'Вручено 22 октября', location: 'Example Town' };
    const reply = (...states: object[]) => parseParcelsAppResponse({ carriers: ['Russian Post'], states: [...states,
      { date: '2026-10-16T11:30:40+00:00', status: 'Arrived at the Post office', carrier: 0, location: 'Example Town, 000000' }] },
    domestic, identity(domestic)).events?.map(({ time, local_time, stage }) => [time ?? local_time, stage]);
    const dated = [['2026-10-22T06:58:40.000Z', 'delivered'], ['2026-10-16T08:30:40.000Z', 'in_transit']];
    // With no carrier, or Russian Post's, the summary repeats the delivery whole hours away.
    expect(reply(summary, delivery)).toEqual(dated);
    expect(reply({ ...summary, carrier: 0 }, delivery)).toEqual(dated);
    // Alone, or minutes off a delivery, it stays.
    expect(reply(summary)).toEqual([['2026-10-22T13:58:40.000', 'delivered'], dated[1]]);
    expect(reply(summary, { ...delivery, date: '2026-10-22T09:28:40+00:00' })).toHaveLength(3);
  });

  it('reads a network nothing places on its copies\' clock, and a later acceptance by another carrier as a hand-over', () => {
    // A line provider outside the catalog files DHLink's scans at the same
    // digits with no place; DPD takes the parcel once it is cleared.
    const xzg = 'XZG000000000WL';
    const scans: [string, string, number][] = [
      ['2026-06-20T02:25:00+00:00', 'Parcel handed', 2],
      ['2026-06-16T18:40:00Z', 'Customs import clearance completed, awaiting pickup by local carrier', 0],
      ['2026-06-16T18:40:00Z', 'Customs import clearance completed, awaiting pickup by local carrier', 1],
      ['2026-06-11T16:43:00Z', 'Package handed over to airline', 0],
      ['2026-06-11T16:43:00Z', 'Package handed over to airline', 1],
      ['2026-06-09T20:51:00Z', 'Order information has been sent to DPD.', 0],
      ['2026-06-09T19:04:00Z', 'Package received & scanned at warehouse', 0],
      ['2026-06-09T19:04:00Z', 'Package received & scanned at warehouse', 1],
    ];
    const carriers = ['Example Line', 'DHLink', 'DPD Group'];
    const json = parseParcelsAppResponse({ carriers, states: scans.map(([date, status, carrier]) => ({ date, status, carrier })) }, xzg, identity(xzg));
    const page = identity(xzg).replace('</table>', `</table><ul class="events">${scans.map(([date, status, carrier]) =>
      carrierRow(DateTime.fromISO(date, { zone: 'UTC' }).toFormat('dd LLL yyyy'), date.slice(11, 16), status, carriers[carrier]!)).join('')}</ul>`);
    // DPD Group's scan keeps its wall clock; four days after the line's, it is still later.
    const expected = [
      [undefined, 'in_transit'], ['2026-06-16T10:40:00.000Z', 'in_transit'], ['2026-06-11T08:43:00.000Z', 'in_transit'],
      ['2026-06-09T12:51:00.000Z', 'registered'], ['2026-06-09T11:04:00.000Z', 'accepted'],
    ];
    for (const parsed of [json, parseParcelsAppHtml(page, xzg)]) {
      expect(parsed.events?.map(({ time, stage }) => [time, stage])).toEqual(expected);
      expect(parsed.current_stage).toBe('in_transit');
    }
    // DPD's own acceptance, before any other carrier moved the parcel, stays one.
    expect(parseParcelsAppResponse({ carriers, states: [{ date: '2026-06-20T02:25:00+00:00', status: 'Parcel handed', carrier: 2 },
      { date: '2026-06-09T20:51:00Z', status: 'Order information has been sent to DPD.', carrier: 0 }] }, xzg, identity(xzg)).current_stage).toBe('accepted');
    // Within a day of another carrier's dated move, a wall clock is not known to be later. Above the move it is still
    // the hand-over, so it does not set the parcel back; below it, it keeps its acceptance.
    const handed = (date: string) => parseParcelsAppResponse({ carriers, states: [{ date, status: 'Parcel handed', carrier: 2 },
      ...[0, 1].map((carrier) => ({ date: '2026-06-16T18:40:00Z', status: scans[1]![1], carrier }))] }, xzg, identity(xzg));
    expect(handed('2026-06-17T08:00:00+00:00').events?.[0]).toMatchObject({ local_time: '2026-06-17T08:00:00.000', stage: 'in_transit' });
    expect(handed('2026-06-16T08:00:00+00:00')).toMatchObject({ current_stage: 'in_transit' });
    expect(handed('2026-06-16T08:00:00+00:00').events?.[1]).toMatchObject({ local_time: '2026-06-16T08:00:00.000', stage: 'accepted' });
  });

  it("reads a forwarder's wall-clock pickup hours after another network's dated moves as the hand-over", () => {
    // Live shape: a forwarder outside the catalog dates its steps by a wall clock,
    // DPD Poland by its own; the forwarder's reference is the number asked.
    const reference = 'ZZZZ000000000';
    const states = [
      { date: '2026-10-20T16:44:18Z', status: 'Goods have been picked up from warehouse', carrier: 0 },
      { date: '2026-10-20T11:09:42+00:00', status: 'Sent abroad', carrier: 1, location: 'Example, Poland' },
      { date: '2026-10-20T11:06:29+00:00', status: 'Receipt of the package at the DPD branch', carrier: 1, location: 'Example, Poland' },
      { date: '2026-10-20T10:49:27Z', status: 'Arrived at overseas warehouse on 10/19, waiting for sorting', carrier: 0 },
      { date: '2026-10-19T23:59:50+00:00', status: 'Package picked up by the courier', carrier: 1 },
      { date: '2026-10-14T09:31:14Z', status: 'Arrived at port, waiting for customs clearance', carrier: 0 },
      { date: '2026-09-05T14:39:03Z', status: 'Container loaded, vessel name and voyage EXAMPLE', carrier: 0 },
    ];
    const parsed = parseParcelsAppResponse({ carriers: ['Example Forwarding', 'DPD Poland'], states }, reference, identity(reference));

    expect(parsed.events?.slice(0, 3).map(({ time, local_time, stage }) => [time ?? local_time, stage])).toEqual([
      ['2026-10-20T16:44:18.000', 'in_transit'], ['2026-10-20T10:49:27.000', 'in_transit'], ['2026-10-20T09:09:42.000Z', 'in_transit'],
    ]);
    expect(parsed.current_stage).toBe('in_transit');
  });

  it('reads XZG on China\'s clock with or without DHLink\'s copies, whatever zone routing passes', () => {
    // Live shape: XZG's own tracker and DHLink's give these digits, on China's clock.
    const xzg = 'XZG000000000WL';
    const times = (carriers: string[], states: [string, string, number][], timezone: string | null = null) =>
      parseParcelsAppResponse({ carriers, destinationCode: 'CH', states: states.map(([date, status, carrier]) => ({ date, status, carrier })) },
        xzg, identity(xzg), timezone).events?.map(({ time }) => time);
    const own: [string, string, number][] = [
      ['2026-06-16T18:40:00Z', 'Customs import clearance completed, awaiting pickup by local carrier', 0],
      ['2026-06-09T20:51:26Z', 'Order information has been sent to DPD.', 0],
      ['2026-06-09T19:04:07Z', 'Package received & scanned at warehouse', 0],
    ];
    const expected = ['2026-06-16T10:40:00.000Z', '2026-06-09T12:51:26.000Z', '2026-06-09T11:04:07.000Z'];
    expect(times(['XZG'], own)).toEqual(expected);
    expect(times(['XZG', 'DPD Group'], own, 'Europe/Zurich')).toEqual(expected);
    // DHLink's copies take DHLink's catalog zone, so each scan stays one.
    expect(times(['XZG', 'DHLink'], [...own, ['2026-06-16T18:40:00Z', own[0]![1], 1], ['2026-06-09T19:04:07Z', own[2]![1], 1]],
      'Europe/Zurich')).toEqual(expected);
    // A location in another country rules the home clock out.
    expect(parseParcelsAppResponse({ carriers: ['XZG'], states: [
      { date: '2026-06-16T18:40:00Z', status: 'Arrived', carrier: 0, location: 'Example Town, Switzerland' },
    ] }, xzg, identity(xzg)).events?.[0]?.time).toBe('2026-06-16T16:40:00.000Z');
  });

  it('reads LIB on China\'s clock, its site code in Putian as no place', () => {
    // Live shape: ParcelsApp names LIB beside DHLink and has its warehouse receipt at "PT", at the digits of
    // DHLink's own row of it on Beijing time; read as Portugal, it came eight hours late.
    const lib = 'LIB000000000YN';
    const scan = (location: string) => parseParcelsAppResponse({ carriers: ['LIB', 'DHLink'], originCode: 'CN', destinationCode: 'US', states: [
      { date: '2026-11-19T16:36:35.000Z', status: 'Package received and scanned at warehouse', carrier: 0, location },
    ] }, lib, identity(lib), 'Asia/Shanghai').events?.[0];
    expect(scan('PT')).toMatchObject({ time: '2026-11-19T08:36:35.000Z', time_zone: 'Asia/Shanghai' });
    expect(scan('PT')).not.toHaveProperty('location');
    // A place in another country still rules the home clock out.
    expect(scan('Example Town, Portugal')).toMatchObject({ time: '2026-11-19T16:36:35.000Z', location: 'Example Town, Portugal' });
  });

  it('reads SwiftX\'s EWR hub on Eastern time, so DHLink\'s copies of its scans stay one with them', () => {
    // Live shape: DHLink relays SwiftX's hub scans on China's clock, and
    // SwiftX's copies carry the hub's wall clock; its label is on GMT-07:00.
    const eyt = 'EYT0000000000HZ';
    const scans = (timezone: string | null = null) => parseParcelsAppResponse({ carriers: ['DHLink', 'SwiftX'], originCode: 'CN', destinationCode: 'US',
      states: [
        { date: '2026-07-08T21:17:44Z', status: 'Departed Origin Hub', carrier: 0, location: 'EWR HUB, United States' },
        { date: '2026-07-08T11:05:12Z', status: 'Arrived at Origin Hub', carrier: 0, location: 'EWR HUB, United States' },
        { date: '2026-07-08T09:17:44Z', status: 'Departed Origin Hub', carrier: 1, location: 'US, EXAMPLE TOWN, EWR HUB' },
        { date: '2026-07-07T23:05:12Z', status: 'Arrived at Origin Hub', carrier: 1, location: 'US, EXAMPLE TOWN, EWR HUB' },
        { date: '2026-06-26T10:12:09Z', status: 'Package received and scanned at warehouse', carrier: 0 },
        { date: '2026-06-24T18:20:31Z', status: 'Shipping Label Created', carrier: 1, location: 'US, SYSTEM, SYSTEM' },
      ] }, eyt, identity(eyt), timezone).events?.map(({ time, description }) => [time, description]);
    const expected = [
      ['2026-07-08T13:17:44.000Z', 'Departed Origin Hub'], ['2026-07-08T03:05:12.000Z', 'Arrived at Origin Hub'],
      ['2026-06-26T02:12:09.000Z', 'Package received and scanned at warehouse'], ['2026-06-25T01:20:31.000Z', 'Shipping Label Created'],
    ];
    expect(scans()).toEqual(expected);
    expect(scans('America/Los_Angeles')).toEqual(expected);
  });

  it("drops a partner's copy that DHLink relays on its US wall clock beside its own row on China's", () => {
    // Live shape: DHLink's feed has SwiftX's label at SwiftX's digits and at DHLink's,
    // the same instant; read on China's clock, the copy came 15 hours early.
    const ktd = 'KTDWE0000000000';
    const own = { date: '2026-10-09T10:32:09Z', status: 'Shipping Label Created', carrier: 0, location: 'SYSTEM, United States' };
    const copy = { ...own, date: '2026-10-08T19:32:09Z' };
    const warehouse = { date: '2026-10-09T00:33:06Z', status: 'Package received & scanned at warehouse', carrier: 0 };
    const times = (states: Record<string, unknown>[], destinationCode = 'US') => parseParcelsAppResponse({ carriers: ['DHLink'],
      originCode: 'CN', destinationCode, states }, ktd, identity(ktd), 'Asia/Shanghai').events?.map(({ time }) => time);
    expect(times([own, warehouse, copy])).toEqual(['2026-10-09T02:32:09.000Z', '2026-10-08T16:33:06.000Z']);
    // Alone, or on a parcel to another country, a row keeps its clock.
    expect(times([warehouse, copy])).toEqual(['2026-10-08T16:33:06.000Z', '2026-10-08T11:32:09.000Z']);
    expect(times([own, warehouse, copy], 'MX')).toHaveLength(3);
  });

  it("drops DHLink's copy of a SwiftX scan at SwiftX's digits when the reply has SwiftX's own row and not DHLink's", () => {
    // Live shape: DHLink's feed relays SwiftX's label and hub scans at SwiftX's digits under the town and
    // state; read on China's clock, each came 13 to 15 hours early beside SwiftX's own row.
    const swx = 'SWX000000000000000001';
    const result = parseParcelsAppResponse({ carriers: ['SwiftX', 'DHLink'], originCode: 'CN', destinationCode: 'US', states: [
      { date: '2026-10-29T11:51:17Z', status: 'Arrived at Destination Hub', carrier: 0, location: 'US, EXAMPLE TOWN, LAX HUB' },
      { date: '2026-10-29T11:51:17Z', status: 'Arrived at Destination Hub', carrier: 1, location: 'EXAMPLE TOWN, California, United States' },
      { date: '2026-10-27T03:10:56Z', status: 'Arrived at Origin Hub', carrier: 0, location: 'US, EXAMPLE TOWN, ORD HUB' },
      { date: '2026-10-27T03:10:56Z', status: 'Arrived at Origin Hub', carrier: 1, location: 'EXAMPLE TOWN, Illinois, United States' },
      { date: '2026-10-09T00:33:06Z', status: 'Package received & scanned at warehouse', carrier: 1 },
      { date: '2026-10-08T19:32:09Z', status: 'Shipping Label Created', carrier: 0, location: 'US, SYSTEM, SYSTEM' },
      { date: '2026-10-08T19:32:09Z', status: 'Shipping Label Created', carrier: 1, location: 'SYSTEM, United States' },
    ] }, swx, identity(swx), 'UTC');
    expect(result.events?.map(({ time, description }) => [time, description])).toEqual([
      ['2026-10-29T18:51:17.000Z', 'Arrived at Destination Hub'], ['2026-10-27T08:10:56.000Z', 'Arrived at Origin Hub'],
      ['2026-10-09T02:32:09.000Z', 'Shipping Label Created'],
      // DHLink's own row stays on China's clock.
      ['2026-10-08T16:33:06.000Z', 'Package received & scanned at warehouse'],
    ]);
  });

  it("reads DHLink's relays of SwiftX's scans on SwiftX's own number at SwiftX's clocks", () => {
    // Live shape: on SwiftX's number the reply holds DHLink's rows alone, at SwiftX's digits under the town and
    // state; DHLink recorded each within four hours of its US reading, and 14 to 20 hours after China's.
    const swx = 'SWX000000000000000001';
    const state = (date: string, status: string, location = 'EXAMPLE TOWN, California, United States') => ({ date, status, carrier: 0, location });
    const states = [
      state('2026-11-15T11:26:41Z', 'Delivered'), state('2026-11-14T08:08:52Z', 'Out for Delivery'),
      state('2026-11-09T23:07:41Z', 'Departed Destination Hub'),
      state('2026-11-06T03:53:36Z', 'Departed Origin Hub', 'EXAMPLE TOWN, New Jersey, United States'),
      state('2026-11-05T19:47:18Z', 'Arrived at Origin Hub', 'EXAMPLE TOWN, New Jersey, United States'),
      state('2026-10-29T07:49:01Z', 'Shipping Label Created', 'SYSTEM, United States'),
    ];
    const times = (number: string, rows = states, destinationCode = 'US') => parseParcelsAppResponse({ carriers: ['DHLink'], originCode: 'CN',
      destinationCode, states: rows }, number, identity(number), 'Asia/Shanghai').events?.map(({ time }) => time);
    expect(times(swx)).toEqual([
      '2026-11-15T19:26:41.000Z', '2026-11-14T16:08:52.000Z', '2026-11-10T07:07:41.000Z',
      '2026-11-06T08:53:36.000Z', '2026-11-06T00:47:18.000Z', '2026-10-29T14:49:01.000Z',
    ]);
    // On DHLink's own number, or a parcel to another country, they keep China's clock.
    const china = ['2026-11-15T03:26:41.000Z', '2026-11-14T00:08:52.000Z', '2026-11-09T15:07:41.000Z',
      '2026-11-05T19:53:36.000Z', '2026-11-05T11:47:18.000Z', '2026-10-28T23:49:01.000Z'];
    expect(times('KTDWE0000000000')).toEqual(china);
    expect(times(swx, states, 'MX')).toEqual(china);
    // Beside DHLink's own label row on China's clock, SwiftX's copy goes and DHLink's row keeps China's.
    const own = state('2026-10-29T22:49:01Z', 'Shipping Label Created', 'SYSTEM, United States');
    expect(times(swx, [own, ...states.slice(-1)])).toEqual(['2026-10-29T14:49:01.000Z']);
  });

  it("reads DHLink's relays of GOFO's scans on a GOFO line at GOFO's clocks", () => {
    // Live shape: the reply files GOFO's scans under GOFO with their offset, and DHLink's pickup at GOFO's hub, the
    // clearance it records there and its label at GOFO's digits; read on China's clock, they came 16 hours early.
    const ktd = 'KTDWE0000000000';
    const gofo = (date: string, status: string) => ({ date, status, carrier: 1, location: 'Chino, CA' });
    const dhlink = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const states = [
      gofo('2026-11-20T04:12:34-08:00', 'Loaded on Vehicle'),
      dhlink('2026-11-20T04:12:34Z', 'Customs import clearance completed, awaiting pickup by local carrier', 'Chino, California, United States'),
      gofo('2026-11-19T23:45:12-08:00', 'Arrived at GOFO Regional Hub'),
      dhlink('2026-11-19T23:45:12Z', 'Package picked up by last-mile carrier', 'Chino, California, United States'),
      dhlink('2026-11-14T09:21:07Z', 'Package left the warehouse', 'Shenzhen'),
      dhlink('2026-11-13T02:33:44Z', 'Shipping Label Created'),
    ];
    const times = (rows: Record<string, unknown>[], carriers = ['DHLink', 'GOFO Express'], destinationCode = 'US') =>
      Object.fromEntries(parseParcelsAppResponse({ carriers, originCode: 'CN', destinationCode, states: rows }, ktd, identity(ktd),
        'Asia/Shanghai').events?.map(({ time, description }) => [description, time]) ?? []);
    expect(times(states)).toEqual({
      'Loaded on Vehicle': '2026-11-20T12:12:34.000Z',
      'Customs import clearance completed, awaiting pickup by local carrier': '2026-11-20T12:12:34.000Z',
      'Arrived at GOFO Regional Hub': '2026-11-20T07:45:12.000Z',
      'Package picked up by last-mile carrier': '2026-11-20T07:45:12.000Z',
      // DHLink's own row in China keeps China's clock.
      'Package left the warehouse': '2026-11-14T01:21:07.000Z',
      'Shipping Label Created': '2026-11-13T10:33:44.000Z',
    });
    // Without GOFO's rows, or on a parcel to another country, DHLink's rows keep China's clock.
    const china = {
      'Customs import clearance completed, awaiting pickup by local carrier': '2026-11-19T20:12:34.000Z',
      'Package picked up by last-mile carrier': '2026-11-19T15:45:12.000Z',
      'Package left the warehouse': '2026-11-14T01:21:07.000Z',
      'Shipping Label Created': '2026-11-12T18:33:44.000Z',
    };
    const own = states.filter(({ carrier }) => carrier === 0);
    expect(times(own, ['DHLink'])).toEqual(china);
    expect(times(states, undefined, 'MX')).toMatchObject(china);
    // Beside DHLink's own label row on China's clock, GOFO's copy goes and DHLink's row keeps China's.
    expect(times([...states, dhlink('2026-11-13T18:33:44Z', 'Shipping Label Created')])['Shipping Label Created']).toBe('2026-11-13T10:33:44.000Z');
  });

  it("reads DHLink's and Techlink's relays of USPS's scans on the clock of the state their place names", () => {
    // Live shape: on a parcel to the US, the line's feed relays USPS's scans at USPS's digits, the state
    // written out or coded before the facility's kind; read on China's clock, they came 13 to 16 hours early.
    const ktd = 'KTDWE0000000000';
    const state = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const times = (carrier: string, states: Record<string, unknown>[], destinationCode = 'US') => parseParcelsAppResponse({ carriers: [carrier],
      originCode: 'CN', destinationCode, states }, ktd, identity(ktd), 'Asia/Shanghai').events?.map(({ time, local_time }) => time ?? local_time);
    const dhlink = [
      state('2026-12-10T07:32:47Z', 'Arrived at USPS Facility', 'EXAMPLE TOWN OHIO DISTRIBUTION CENTER'),
      state('2026-12-09T16:40:59Z', 'Accepted at USPS Facility', 'EXAMPLE TOWN, Illinois Distribution Center'),
      state('2026-12-06T18:05:15Z', 'Customs import clearance completed'),
      state('2026-11-19T04:51:15Z', 'Shipping Label Created', 'EXAMPLE TOWN, New York'),
      state('2026-11-19T04:51:00Z', 'Shipping Label Created, USPS Awaiting Item', 'EXAMPLE TOWN, New York 10001'),
    ];
    expect(times('DHLink', dhlink)).toEqual([
      '2026-12-10T12:32:47.000Z', '2026-12-09T22:40:59.000Z', '2026-12-06T10:05:15.000Z', '2026-11-19T09:51:15.000Z', '2026-11-19T09:51:00.000Z',
    ]);
    // On a parcel to another country they keep China's.
    expect(times('DHLink', dhlink.slice(0, 2), 'MX')).toEqual(['2026-12-09T23:32:47.000Z', '2026-12-09T08:40:59.000Z']);
    // USPS's words at no state keep their wall clock; a plain label there keeps China's.
    expect(times('DHLink', [state('2026-12-10T03:53:00Z', 'In Transit to Next Facility', 'United States'),
      state('2026-11-19T04:51:15Z', 'Shipping Label Created', 'SYSTEM, United States')]))
      .toEqual(['2026-12-10T03:53:00.000', '2026-11-18T20:51:15.000Z']);
    expect(times('TechLink', [
      state('2026-12-01T10:15:00Z', 'Departed USPS Facility -> Your item departed our EXAMPLE CITY CA DISTRIBUTION CENTER destination facility.',
        'EXAMPLE CITY CA DISTRIBUTION CENTER'),
      state('2026-11-29T07:26:00Z', 'Accepted at USPS Facility', 'EXAMPLE CITY CA DISTRIBUTION CENTER'),
    ])).toEqual(['2026-12-01T18:15:00.000Z', '2026-11-29T15:26:00.000Z']);
  });

  it('reads SwiftX\'s listed sites in their zone, its labels on GMT-07:00 in every season and its other scans on Pacific time', () => {
    const swx = 'SWX000000000000000001';
    const times = (states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers: ['SwiftX'], states }, swx, identity(swx)).events?.map(({ time }) => time);
    expect(times([
      { date: '2026-01-17T06:15:30Z', status: 'Arrived at Destination Hub', carrier: 0, location: 'US, EXAMPLE CITY, ABC HUB' },
      { date: '2026-01-14T22:40:05Z', status: 'Departed Origin Hub', carrier: 0, location: 'US, EXAMPLE TOWN, EWR HUB' },
      { date: '2026-01-12T03:42:21Z', status: 'Shipping Label Created', carrier: 0, location: 'US, SYSTEM, SYSTEM' },
    ])).toEqual(['2026-01-17T14:15:30.000Z', '2026-01-15T03:40:05.000Z', '2026-01-12T10:42:21.000Z']);
    // The hub with its ZIP code after it, alone, is the same site: read on Pacific, it came three hours after
    // the same scan at the hub under its town.
    expect(times([{ date: '2026-01-14T22:40:00Z', status: 'Departed Origin Hub', carrier: 0, location: 'EWR HUB 07008' }]))
      .toEqual(['2026-01-15T03:40:00.000Z']);
    // A label at the hub keeps the label's clock.
    expect(times([{ date: '2026-01-12T03:42:21Z', status: 'Shipping Label Created', carrier: 0, location: 'US, EXAMPLE TOWN, EWR HUB' }]))
      .toEqual(['2026-01-12T10:42:21.000Z']);
    // The rendered page prints no site, but names the label.
    expect(parseParcelsAppHtml(identity(swx).replace('</table>', `</table><ul class="events">${
      carrierRow('12 Jan 2026', '03:42', 'Shipping Label Created', 'SwiftX')}</ul>`), swx).events?.[0]?.time).toBe('2026-01-12T10:42:00.000Z');
  });

  it("dates SwiftX's New Jersey warehouse and the deliveries it sends out on Eastern time", () => {
    // Live shape: SwiftX's own tracker gives these scans -04:00, to the second.
    const swx = 'SWX000000000000000001';
    const times = (states: Record<string, unknown>[]) =>
      parseParcelsAppResponse({ carriers: ['SwiftX'], states }, swx, identity(swx)).events?.map(({ time, description }) => [time, description]);
    expect(times([
      { date: '2026-10-26T07:13:03Z', status: 'Out for Delivery', carrier: 0, location: 'US, EXAMPLE TOWN, EWR_NJ Warehouse' },
      { date: '2026-10-23T11:12:29Z', status: 'Delivery failed', carrier: 0, location: 'US, Example Village' },
      { date: '2026-10-23T06:39:42Z', status: 'Out for Delivery', carrier: 0, location: 'US, EXAMPLE TOWN, EWR_NJ Warehouse' },
      { date: '2026-10-23T02:45:41Z', status: 'Arrived At Warehouse', carrier: 0, location: 'US, EXAMPLE TOWN, EWR_NJ Warehouse' },
      { date: '2026-10-23T02:44:16Z', status: 'Departed Destination Hub', carrier: 0, location: 'US, EXAMPLE TOWN, EWR HUB' },
      { date: '2026-10-19T10:22:17Z', status: 'Shipping Label Created', carrier: 0, location: 'US, SYSTEM, SYSTEM' },
    ])).toEqual([
      ['2026-10-26T11:13:03.000Z', 'Out for Delivery'], ['2026-10-23T15:12:29.000Z', 'Delivery failed'],
      ['2026-10-23T10:39:42.000Z', 'Out for Delivery'], ['2026-10-23T06:45:41.000Z', 'Arrived At Warehouse'],
      ['2026-10-23T06:44:16.000Z', 'Departed Destination Hub'], ['2026-10-19T17:22:17.000Z', 'Shipping Label Created'],
    ]);
    // The DFW hub and its warehouses in Texas, and the deliveries they send out, are on Central time.
    expect(times([
      { date: '2026-11-12T15:20:11Z', status: 'Delivered', carrier: 0, location: 'US, Example Village' },
      { date: '2026-11-12T08:02:45Z', status: 'Out for Delivery', carrier: 0, location: 'US, EXAMPLE TOWN, DFW_AUS Warehouse' },
      { date: '2026-11-11T21:30:05Z', status: 'Arrived At Warehouse', carrier: 0, location: 'US, EXAMPLE TOWN, DFW_DC Warehouse' },
      { date: '2026-11-11T09:14:40Z', status: 'Departed Destination Hub', carrier: 0, location: 'US, EXAMPLE TOWN, DFW HUB' },
    ])?.map(([time]) => time)).toEqual([
      '2026-11-12T21:20:11.000Z', '2026-11-12T14:02:45.000Z', '2026-11-12T03:30:05.000Z', '2026-11-11T15:14:40.000Z',
    ]);
    // So are the warehouse in Bensenville, beside its ORD hub, and a delivery that names the ZIP code alone.
    expect(times([
      { date: '2026-12-22T08:03:00Z', status: 'Delivery failed', carrier: 0, location: '60000' },
      { date: '2026-12-19T20:02:57Z', status: 'Out for Delivery', carrier: 0, location: 'US, BENSENVILLE, ORDC Warehouse' },
    ])?.map(([time]) => time)).toEqual(['2026-12-22T14:03:00.000Z', '2026-12-20T02:02:57.000Z']);
    // Its HOU hub in Houston is on Central time, and an Eastern airport's hub or warehouse on Eastern.
    expect(times([
      { date: '2026-12-06T22:16:10Z', status: 'Arrived at Destination Hub', carrier: 0, location: 'US, HOUSTON, HOU HUB' },
      { date: '2026-12-05T04:20:00Z', status: 'Arrived At Warehouse', carrier: 0, location: 'US, EXAMPLE TOWN, EWR_JFK Warehouse' },
      { date: '2026-12-04T04:20:00Z', status: 'Arrived at Destination Hub', carrier: 0, location: 'US, EXAMPLE TOWN, ATL HUB' },
    ])?.map(([time]) => time)).toEqual(['2026-12-07T04:16:10.000Z', '2026-12-05T09:20:00.000Z', '2026-12-04T09:20:00.000Z']);
    // A delivery with no listed site before it keeps SwiftX's Pacific time.
    expect(times([
      { date: '2026-10-23T11:12:29Z', status: 'Delivered', carrier: 0, location: 'US, Example Village' },
      { date: '2026-10-23T06:39:42Z', status: 'Out for Delivery', carrier: 0, location: 'US, EXAMPLE CITY, ABC Warehouse' },
    ])?.map(([time]) => time)).toEqual(['2026-10-23T18:12:29.000Z', '2026-10-23T13:39:42.000Z']);
  });

  it("reads GLS's rows on a GlobalPost parcel on GLS's clock at its gateway abroad and on the depot's after it", () => {
    const state = (date: string, location: string, status = 'The parcel has left the parcel center.') => ({ date, status, carrier: 0, location });
    const clocks = (carrier: string) => parseParcelsAppResponse({ carriers: [carrier], states: [
      state('2026-11-25T03:12:20Z', 'Utrecht, Netherlands'), state('2026-11-19T04:26:31Z', 'US ORD gateway'),
      state('2026-11-17T07:31:00Z', 'Itasca, IL', 'Arrived at GlobalPost Facility'),
    ] }, number, identity(), 'America/New_York').events?.map((scan) => [scan.time, scan.time_zone]);
    expect(clocks('GlobalPost')).toEqual([['2026-11-25T02:12:20.000Z', 'Europe/Amsterdam'], ['2026-11-19T03:26:31.000Z', 'Europe/Berlin'],
      ['2026-11-17T12:31:00.000Z', 'America/New_York']]);
    expect(clocks('GLS')?.slice(0, 2)).toEqual([['2026-11-25T02:12:20.000Z', 'Europe/Amsterdam'], ['2026-11-19T03:26:31.000Z', 'Europe/Berlin']]);
  });

  it("reads ePost Global's feed, filed under EasyShip, on the clocks ePost Global's own tracker gives it", () => {
    const state = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const states = [
      state('2026-11-06T06:30:09Z', 'The parcel has left the parcel center.', 'US ORD gateway'),
      state('2026-11-04T02:22:34Z', 'In transit to GLSEU tracking #:  000000000000'),
      state('2026-11-04T02:21:34Z', 'Parcel Shipped', 'Example City IL'),
      state('2026-11-03T08:43:30Z', 'Shipment in Transit to the ePost Global Processing Center'),
    ];
    const clocks = (feed: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['EasyShip'], states: feed }, number, identity(), 'America/Los_Angeles')
      .events?.map((scan) => scan.time ?? scan.local_time);
    // GLS Europe's row on Berlin's clock, even at its US gateway; a processing center's scan on its state's;
    // ePost Global's handover and label keep their wall clocks, as its own tracker's rows do.
    expect(clocks(states)).toEqual(['2026-11-06T05:30:09.000Z', '2026-11-04T08:21:34.000Z', '2026-11-04T02:22:34.000', '2026-11-03T08:43:30.000']);
    // Without ePost Global's label or handover, an EasyShip feed is read as before; GLS's gateway is on GLS's clock in any feed.
    expect(clocks([state('2026-11-06T06:30:09Z', 'Departed Hub', 'Los Angeles, CA'), states[0]!])).toEqual(['2026-11-06T14:30:09.000Z', '2026-11-06T05:30:09.000Z']);
    // Royal Mail's British partner's rows on London's clock, even one placed in the United States.
    expect(clocks([
      state('2026-11-07T14:30:00Z', 'Ready for Collection'),
      state('2026-11-03T18:58:00Z', 'Departed Hub', 'US'),
      state('2026-11-02T23:56:32Z', 'In transit to ROYALMAIL 48 TRACKED tracking #: GB000000005GB'),
      state('2026-11-02T23:55:32Z', 'Parcel Shipped', 'Example City IL'),
    ])).toEqual(['2026-11-07T14:30:00.000Z', '2026-11-03T18:58:00.000Z', '2026-11-03T05:55:32.000Z', '2026-11-02T23:56:32.000']);
    // DPD's European network's rows, its customs release at Amsterdam among them, on Central European time.
    expect(clocks([
      state('2026-11-12T05:57:57Z', 'Inbound parcel / first scan at destination depot.'),
      state('2026-11-08T14:10:38Z', 'Cleared Customs', 'AMSTERDAM'),
      state('2026-11-04T08:19:30Z', 'In transit to DPD EU Normal tracking#: 00000000000000'),
      state('2026-11-04T08:18:30Z', 'Parcel Shipped', 'Example City IL'),
    ])).toEqual(['2026-11-12T04:57:57.000Z', '2026-11-08T13:10:38.000Z', '2026-11-04T14:18:30.000Z', '2026-11-04T08:19:30.000']);
    // USPS's scans in the United States are on Central time, two hours ahead of a facility in California. Any other
    // partner's rows keep their wall clock, as ePost Global's own tracker keeps them.
    expect(clocks([
      state('2026-10-28T12:10:00Z', 'ARRIVED AT INTERNATIONAL SERVICE CENTER', 'EXAMPLE CITY CA EXAMPLE HUB'),
      state('2026-10-26T16:06:00Z', 'In transit to USPS tracking #: UM000000000US'),
      state('2026-10-26T16:05:00Z', 'Parcel Shipped', 'Example City CA,90000'),
      state('2026-10-24T05:41:00Z', 'DEPARTED SHIPPING PARTNER FACILITY', 'EXAMPLE CITY'),
      state('2026-10-23T15:27:00Z', 'Shipment in Transit to the ePost Global Processing Center'),
    ])).toEqual(['2026-10-28T17:10:00.000Z', '2026-10-26T23:05:00.000Z', '2026-10-26T16:06:00.000', '2026-10-24T10:41:00.000Z',
      '2026-10-23T15:27:00.000']);
    // ParcelsApp files the same feed under ePost Global's own name too, with the same digits: read on ePost Global's
    // home clock, its copies of USPS's scans in New York and Milan came three and nine hours after USPS's own.
    const named = (feed: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['ePost Global'], states: feed }, number, identity())
      .events?.map((scan) => scan.time ?? scan.local_time);
    expect(named(states)).toEqual(clocks(states));
    expect(named([
      state('2026-10-30T11:20:00Z', 'Departed', 'Milan,IT'),
      state('2026-10-29T19:48:00Z', 'ORIGIN AIRLINE CARRIER DEPARTED', 'New York City,US'),
      state('2026-10-26T16:06:00Z', 'In transit to USPS tracking #: UM000000000US'),
      state('2026-10-26T16:05:00Z', 'Parcel Shipped', 'Example City CA,90000'),
      state('2026-10-23T15:27:00Z', 'Shipment in Transit to the ePost Global Processing Center'),
    ])).toEqual(['2026-10-30T11:20:00.000', '2026-10-29T19:48:00.000', '2026-10-26T23:05:00.000Z', '2026-10-26T16:06:00.000',
      '2026-10-23T15:27:00.000']);
  });

  it("reads ePost Global's record of the shipper's data and its label on the clock of the shipper's ZIP code", () => {
    const state = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const feed = (zip: string, originCode = 'US') => [
      state('2026-11-20T06:53:00Z', 'In transit to GLSEU tracking #:  000000000000'),
      state('2026-11-20T06:52:00Z', 'Parcel Shipped', 'Example City IL'),
      state('2026-11-16T10:41:00Z', 'Shipment in Transit to the ePost Global Processing Center'),
      state('2026-11-16T10:40:00Z', 'Data Received', `${zip},${zip}`),
    ].map((row) => ({ row, originCode }));
    const read = (rows: ReturnType<typeof feed>) => parseParcelsAppResponse({ carriers: ['ePost Global'], originCode: rows[0]!.originCode,
      states: rows.map(({ row }) => row) }, number, identity()).events?.map((scan) => [scan.time ?? scan.local_time, scan.time_zone_basis]);
    // A ZIP code in New York State: on New York's clock, as GlobalPost's own row of the record is. Read on the processing center's,
    // they came an hour late. They lend that clock to no row, so the handover keeps its wall clock.
    expect(read(feed('12200'))).toEqual([['2026-11-20T12:52:00.000Z', 'place'], ['2026-11-20T06:53:00.000', undefined],
      ['2026-11-16T15:41:00.000Z', 'neighbour'], ['2026-11-16T15:40:00.000Z', 'neighbour']]);
    // A ZIP code of a state with several clocks that no town settles, or a parcel from abroad, keeps the wall clocks.
    expect(read(feed('83600'))?.slice(2)).toEqual([['2026-11-16T10:41:00.000', undefined], ['2026-11-16T10:40:00.000', undefined]]);
    expect(read(feed('12200', 'DE'))?.slice(2)).toEqual([['2026-11-16T10:41:00.000', undefined], ['2026-11-16T10:40:00.000', undefined]]);
  });

  it('reads the networks ParcelsApp names its own way on their home clock', () => {
    const times = (carriers: string[], states: Record<string, unknown>[], trackingNumber = number) =>
      parseParcelsAppResponse({ carriers, states }, trackingNumber, identity(trackingNumber)).events?.map((scan) => scan.time);
    const scan = (date: string, location?: string) => ({ date, status: 'In transit', carrier: 0, ...(location ? { location } : {}) });
    // Live shapes (2026-10-10). The network's own instants on its clock, wherever the scan was.
    expect(times(['Italy Post'], [scan('2026-10-02T10:07:00Z', 'from the operational headquarters of EXAMPLE (XX)')]))
      .toEqual(['2026-10-02T08:07:00.000Z']);
    expect(times(['New Zealand Post'], [scan('2026-01-11T07:40:00Z'), scan('2025-12-17T11:15:00Z', 'Hong Kong')]))
      .toEqual(['2026-01-10T18:40:00.000Z', '2025-12-16T22:15:00.000Z']);
    // Its rows of the origin post's collection and outbound depot, at that post's minute; a country with several clocks keeps Auckland's.
    const collected = { date: '2026-01-05T16:20:00Z', status: 'Your item has been collected by the overseas postal service and is en route to their depot.', carrier: 0 };
    expect(['EE000000005BR', 'EE000000005JP', 'EE000000005AU'].flatMap((item) => times(['New Zealand Post'], [collected], item)))
      .toEqual(['2026-01-05T19:20:00.000Z', '2026-01-05T07:20:00.000Z', '2026-01-05T03:20:00.000Z']);
    expect(times(['New Zealand Post'], [{ ...collected, status: 'Your item has arrived at an overseas depot and is being prepared for sending to New Zealand.' }], 'RR000000000BR'))
      .toEqual(['2026-01-05T19:20:00.000Z']);
    expect(times(['Singapore Post'], [scan('2026-07-07T14:44:00+00:00')])).toEqual(['2026-07-07T06:44:00.000Z']);
    expect(times(['SunYou - Sytrack'], [scan('2021-07-20T11:30:00Z', '1000')])).toEqual(['2021-07-20T03:30:00.000Z']);
    // Shopee's UTC+8 clock in Brazil: SPX's own tracker has the same scans eight hours earlier.
    expect(times(['Shopee Express Brazil'], [scan('2026-05-22T22:20:30Z', 'LM Hub_RJ_Example Hub'), scan('2026-05-19T21:47:46Z')]))
      .toEqual(['2026-05-22T14:20:30.000Z', '2026-05-19T13:47:46.000Z']);
    // Yanwen's own row states its shipment information +08:00, at the minute ParcelsApp labels UTC.
    expect(times(['Yanwen Logistics'], [scan('2026-11-04T09:26:00Z')])).toEqual(['2026-11-04T01:26:00.000Z']);
    // A name is looked up in the table's own keys only: "Constructor" has no home clock, and its scan keeps its wall clock.
    expect(parseParcelsAppResponse({ carriers: ['Constructor'], states: [scan('2026-12-05T18:43:08+00:00')] }, number, identity()).events
      ?.map((event) => [event.time, event.local_time])).toEqual([[undefined, '2026-12-05T18:43:08.000']]);
    // SF Express's own tracker states a collection in China at 10:43:08Z, the instant of ParcelsApp's China digits.
    expect(times(['SF-Express'], [scan('2026-12-05T18:43:08+00:00')])).toEqual(['2026-12-05T10:43:08.000Z']);
    // Its copy of the delivering post's scan at an office no step locates is on the destination's clock:
    // Poczta Polska's "Doręczona" had the digits of Poland Post's own delivery, stated +01:00, and stays one scan with it.
    const relayed = parseParcelsAppResponse({ carriers: ['Yanwen Logistics', 'Poland Post'], destination: 'Poland', destinationCode: 'PL',
      states: [{ date: '2026-11-09T11:53:00Z', status: 'Doręczona', carrier: 0, location: 'UP Example 9' },
        { date: '2026-11-09T11:53:00+01:00', status: 'Delivered', carrier: 1, location: 'UP Example 9, Example, 00-000' },
        { date: '2026-11-03T18:38:00Z', status: 'International shipment release - Import', carrier: 0 }] }, number, identity()).events;
    // Its own row of the import release is on the destination's clock too, as Yanwen's own feed states it.
    expect(relayed?.map((event) => [event.description, event.time, event.stage])).toEqual([
      ['Doręczona', '2026-11-09T10:53:00.000Z', 'delivered'],
      ['International shipment release - Import', '2026-11-03T17:38:00.000Z', 'in_transit']]);
    // Yanwen states its destination leg at the destination's offset, and its legs in China +08:00. Read on China's clock,
    // ParcelsApp's copies of a parcel's arrival and clearance in Britain came eight hours before Yanwen's own instants of
    // them. Bound for a country of several clocks, they keep their wall clock: read on China's, an arrival at an
    // Australian airport came two hours after Yanwen's own row of it, stated +10:00.
    const leg = (destinationCode: string, location?: string) => parseParcelsAppResponse({ carriers: ['Yanwen Logistics'], destinationCode,
      states: [{ date: '2026-11-20T09:12:00Z', status: 'International shipment release - Import', carrier: 0 },
        { date: '2026-11-19T22:47:00Z', status: 'Port of destination - Arrival', carrier: 0 },
        { date: '2026-11-19T15:05:00Z', status: 'Arrived at destination airport', carrier: 0, ...(location ? { location } : {}) },
        { date: '2026-11-17T06:33:00Z', status: 'Departed from origin airport', carrier: 0 }] }, number, identity()).events
      ?.map((event) => event.time ?? event.local_time);
    expect(leg('GB')).toEqual(['2026-11-20T09:12:00.000Z', '2026-11-19T22:47:00.000Z', '2026-11-19T15:05:00.000Z', '2026-11-16T22:33:00.000Z']);
    expect(leg('AU', 'EXA')).toEqual(['2026-11-20T09:12:00.000', '2026-11-19T22:47:00.000', '2026-11-19T15:05:00.000', '2026-11-16T22:33:00.000Z']);
    // So are the delivering carrier's rows it relays after the batch hand-over: read on China's clock, a French sort came
    // seven hours before Yanwen's own instant of it, stated +01:00.
    const lastMile = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['Yanwen Logistics'], destinationCode,
      states: [{ date: '2026-12-21T09:18:00Z', status: 'Your shipment is in process at sorting center', carrier: 0 },
        { date: '2026-12-20T20:54:00Z', status: 'Batch delivery to carrier', carrier: 0 }] }, number, identity()).events
      ?.map((event) => event.time ?? event.local_time);
    expect(lastMile('FR')).toEqual(['2026-12-21T08:18:00.000Z', '2026-12-20T19:54:00.000Z']);
    expect(lastMile('US')).toEqual(['2026-12-21T09:18:00.000', '2026-12-20T20:54:00.000']);
    // So are the short labels of the last mile's own feed, which Yanwen never states at China's offset: read on China's
    // clock, a round in Sydney came three hours after the delivering carrier's own row of it, where the two are one scan. A
    // place that names no state keeps its wall clock, and one in another country is read as any other scan's.
    const delivering = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['Yanwen Logistics', 'YTO Express'], destinationCode,
      states: [{ date: '2026-12-11T18:37:00Z', status: 'Delivered', carrier: 0, location: 'Example Bay' },
        { date: '2026-12-10T22:52:00Z', status: 'Out for delivery', carrier: 0, location: 'SYDNEY FACILITY' },
        { date: '2026-12-10T19:52:00Z', status: 'Out for delivery', carrier: 1, location: 'SYDNEY Station' },
        { date: '2026-12-09T07:10:00Z', status: 'Inbound', carrier: 0 },
        { date: '2026-12-08T09:30:00Z', status: 'Received', carrier: 0, location: 'Hong Kong' },
        { date: '2026-12-01T10:00:00Z', status: 'Yanwen Pickup Scan', carrier: 0 }] }, number, identity()).events
      ?.map((event) => event.time ?? event.local_time);
    expect(delivering('AU')).toEqual(['2026-12-11T18:37:00.000', '2026-12-10T11:52:00.000Z', '2026-12-09T07:10:00.000',
      '2026-12-08T01:30:00.000Z', '2026-12-01T02:00:00.000Z']);
    expect(delivering('GB')).toEqual(['2026-12-11T18:37:00.000Z', '2026-12-10T22:52:00.000Z', '2026-12-10T11:52:00.000Z', '2026-12-09T07:10:00.000Z',
      '2026-12-08T01:30:00.000Z', '2026-12-01T02:00:00.000Z']);
    // So are WanbExpress's relays of them, Cainiao's step before the sentence, at Cainiao's digits +01:00.
    expect(parseParcelsAppResponse({ carriers: ['WANBExpress'], destinationCode: 'FR', states: [
      { date: '2026-12-21T03:25:00Z', status: 'Sorting Center Inbound, Your shipment has arrived at sorting center', carrier: 0, location: 'Metz' },
      { date: '2026-12-14T13:55:00Z', status: 'Parcel Data Received', carrier: 0 }] }, number, identity()).events?.map((event) => event.time))
      .toEqual(['2026-12-21T02:25:00.000Z', '2026-12-14T05:55:00.000Z']);
    // And its relays of Cainiao's own steps after the flight, in Cainiao's words: AliExpress's own rows of them state +01:00.
    const wanb = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['WANBExpress'], destinationCode, states: [
      { date: '2026-12-21T10:29:24Z', status: '[Example] Received by local delivery company', carrier: 0 },
      { date: '2026-12-20T23:17:00Z', status: 'Departed from transit country/region', carrier: 0 },
      { date: '2026-12-20T14:28:10Z', status: 'Import customs clearance started', carrier: 0 },
      { date: '2026-12-20T13:06:00Z', status: 'Arrived at linehaul office', carrier: 0 },
      { date: '2026-12-14T13:55:00Z', status: 'Parcel Data Received', carrier: 0 }] }, number, identity()).events?.map((event) => event.time ?? event.local_time);
    expect(wanb('FR')).toEqual(['2026-12-21T09:29:24.000Z', '2026-12-20T22:17:00.000Z', '2026-12-20T13:28:10.000Z', '2026-12-20T12:06:00.000Z',
      '2026-12-14T05:55:00.000Z']);
    expect(wanb('US')?.slice(1, 4)).toEqual(['2026-12-20T23:17:00.000Z', '2026-12-20T14:28:10.000Z', '2026-12-20T13:06:00.000Z']);
    // FAR's tracker states each scan's offset, China's or the last-mile carrier's abroad, and ParcelsApp
    // keeps the digits alone: read on FAR's Chinese clock, an Argentine scan came 11 hours early.
    const far = parseParcelsAppResponse({ carriers: ['FAR'], states: [scan('2026-11-06T06:39:05Z'), scan('2026-11-04T13:19:00Z', 'Example City')] },
      number, identity(), 'Asia/Shanghai').events;
    expect(far?.map((event) => [event.time, event.local_time])).toEqual([[undefined, '2026-11-06T06:39:05.000'], [undefined, '2026-11-04T13:19:00.000']]);
    // So do YITU's: its rows' offsets are not always theirs, and read on its Beijing clock, YWE's order record it relays came
    // eight hours before YWE's own instant of it.
    const yitu = parseParcelsAppResponse({ carriers: ['YTGYL'], states: [scan('2026-12-02T20:00:58Z', 'Example'), scan('2026-12-02T16:47:36Z')] },
      number, identity(), 'Asia/Shanghai').events;
    expect(yitu?.map((event) => [event.time, event.local_time])).toEqual([[undefined, '2026-12-02T20:00:58.000'], [undefined, '2026-12-02T16:47:36.000']]);
    // CTT Express's own tracker has its offices' scans an hour earlier in winter, at Madrid's
    // offset, and a row without an office at the instant ParcelsApp gives.
    expect(times(['CTT Express'], [scan('2026-11-05T14:38:00Z', 'C.O. EXAMPLE B10'), scan('2026-10-29T16:15:42Z'),
      scan('2026-07-04T12:23:00Z', 'C.O. EXAMPLE B10')]))
      .toEqual(['2026-11-05T13:38:00.000Z', '2026-10-29T16:15:42.000Z', '2026-07-04T10:23:00.000Z']);
    // International Bridge's rows are UTC instants, at the minutes USPS states for the same scans, wherever its place.
    expect(times(['International Bridge'], [scan('2026-11-18T23:00:00Z', 'United States, Example, NY, 10001'),
      scan('2026-11-18T18:54:14Z', 'United States, Example, NY, 10001'), scan('2026-11-13T16:43:03Z')]))
      .toEqual(['2026-11-18T23:00:00.000Z', '2026-11-18T18:54:14.000Z', '2026-11-13T16:43:03.000Z']);
    // Intelcom Express's dates are Intelcom's instants on Montreal's clock, in summer and in winter; Dragonfly
    // Shipping Canada's are the instants.
    expect(times(['Intelcom Express'], [scan('2026-12-01T10:12:34Z'), scan('2026-09-08T16:23:45Z')]))
      .toEqual(['2026-12-01T15:12:34.000Z', '2026-09-08T20:23:45.000Z']);
    expect(times(['Dragonfly Shipping Canada'], [scan('2026-09-08T20:23:45Z')])).toEqual(['2026-09-08T20:23:45.000Z']);
    // So are Dragonfly's in the Netherlands and Australia.
    for (const name of ['Dragonfly Netherlands', 'Dragonfly Shipping Australia']) {
      expect(times([name], [scan('2026-12-03T13:46:14Z'), scan('2026-09-23T23:49:19Z')]), name)
        .toEqual(['2026-12-03T13:46:14.000Z', '2026-09-23T23:49:19.000Z']);
    }
    // Landmark Global's page clock is US Central's, whatever zone the check suggests.
    const landmark = { carriers: ['Landmark Global'], states: [scan('2026-10-14T09:00:00Z', 'Example City, Germany'), scan('2026-01-14T09:00:00Z')] };
    for (const hint of [null, 'Europe/Zurich']) {
      expect(parseParcelsAppResponse(landmark, number, identity(number), hint).events?.map((event) => event.time))
        .toEqual(['2026-10-14T14:00:00.000Z', '2026-01-14T15:00:00.000Z']);
    }
    // Local clocks checked at home: another country's location comes first.
    expect(times(['South Korea Post'], [scan('2026-09-30T13:48:00Z', 'Example Post Office'), scan('2026-09-29T12:00:00Z', 'Example City, Germany')]))
      .toEqual(['2026-09-30T04:48:00.000Z', '2026-09-29T10:00:00.000Z']);
    expect(times(['Posten Norge - Norway Post'], [scan('2026-09-30T09:38:23Z'), scan('2026-09-30T06:17:37Z', 'Example Town, Denmark, 1000')]))
      .toEqual(['2026-09-30T07:38:23.000Z', '2026-09-30T04:17:37.000Z']);
    for (const name of ['Royal Mail', 'Parcelforce', 'Parcelforce Worldwide']) {
      expect(times([name], [scan('2026-09-16T14:39:39Z', 'Example DO')])).toEqual(['2026-09-16T13:39:39.000Z']);
    }
    expect(times(['Japan Post'], [scan('2026-10-02T10:27:00Z', 'Example Town')])).toEqual(['2026-10-02T01:27:00.000Z']);
    for (const name of ['Yodel', 'InPost UK', 'Collect+']) {
      expect(times([name], [scan('2026-09-29T21:42:44Z'), scan('2026-09-28T09:00:00Z', 'Example City, Poland')]))
        .toEqual(['2026-09-29T20:42:44.000Z', '2026-09-28T07:00:00.000Z']);
    }
    expect(times(['Pekaes'], [scan('2026-10-14T09:00:00Z', 'Example City, Latvia'), scan('2026-10-13T07:39:54Z', 'EXAMPLE TOWN'), scan('2026-10-13T05:10:00Z')]))
      .toEqual(['2026-10-14T06:00:00.000Z', '2026-10-13T05:39:54.000Z', '2026-10-13T03:10:00.000Z']);
    // A DPD UK depot number named "DPD France": DPD UK's clock. A French one keeps Paris.
    const dpd = [scan('2026-07-22T14:17:00Z')];
    expect(times(['DPD France'], dpd, '15500000000000')).toEqual(['2026-07-22T13:17:00.000Z']);
    expect(times(['DPD France'], dpd, '10000000000000')).toEqual(['2026-07-22T12:17:00.000Z']);
    expect(parseParcelsAppHtml(rendered(carrierRow('02 Oct 2026', '10:07', 'In transit', 'Italy Post')), number).events?.[0]?.time)
      .toBe('2026-10-02T08:07:00.000Z');
  });

  it('reads a DPD network\'s name on the clock of the group\'s network the parcel is filed under', async () => {
    // DPD's networks answer for each other's parcels through one guest service, and ParcelsApp names
    // "DPD France" for a parcel of Jadlog, DPD's network in Brazil, with no place. Jadlog's own rows
    // have ParcelsApp's digits on Sao Paulo's clock.
    const payload = { carriers: ['DPD France'], states: [
      { date: '2026-11-13T11:29:00Z', status: 'At delivery center', carrier: 0 },
      { date: '2026-11-13T07:55:00Z', status: 'In transit', carrier: 0 },
    ] };
    const tracker = new ParcelsAppTracker({ httpClient: { fetch: () => Promise.resolve(payload) } as unknown as ParcelsAppHttpClient });
    const times = async (timezone: string | null, carrier: string | null) =>
      (await tracker.fetch('10000000000000', 5000, null, timezone, undefined, carrier)).events?.map((event) => event.time);
    expect(await times('America/Sao_Paulo', 'jadlog')).toEqual(['2026-11-13T14:29:00.000Z', '2026-11-13T10:55:00.000Z']);
    // Filed under DPD France, another carrier or none, they keep Paris.
    for (const [timezone, carrier] of [['Europe/Paris', 'dpd-fr'], ['America/Sao_Paulo', 'correios-br'], [null, null]] as const) {
      expect(await times(timezone, carrier), String(carrier)).toEqual(['2026-11-13T10:29:00.000Z', '2026-11-13T06:55:00.000Z']);
    }
  });

  it('reads DPD Germany\'s page on Berlin\'s clock wherever it scanned, and DPD Portugal\'s own scans on Lisbon\'s', () => {
    // A German parcel DPD Portugal delivers: ParcelsApp copies DPD Germany's page as "DPD", with the digits it writes
    // on Berlin's clock beside a Portuguese depot, and DPD Portugal's scans in capitals, with that network's digits.
    const read = (states: Record<string, unknown>[], number: string) => parseParcelsAppResponse({
      carriers: ['DPD', 'DPD Portugal'], originCode: 'DE', destinationCode: 'PT', states,
    }, number, identity(number)).events?.map((event) => event.time);
    const states = [
      { date: '2026-12-18T09:02:00Z', status: 'Parcel out for delivery', carrier: 0, location: 'Example Hub, Portugal' },
      { date: '2026-12-18T08:02:00Z', status: 'IN DISTRIBUTION', carrier: 1 },
      { date: '2026-12-15T04:19:00Z', status: 'HUB PASSAGE', carrier: 1 },
      { date: '2026-12-14T19:59:00Z', status: 'Parcelinfo handed to DPD', carrier: 0, location: 'Example Town, Germany' },
    ];
    expect(read(states, '01500000000000')).toEqual([
      '2026-12-18T08:02:00.000Z', '2026-12-18T08:02:00.000Z', '2026-12-15T04:19:00.000Z', '2026-12-14T18:59:00.000Z']);
    // On another network's number the depot's place dates the page's scan.
    expect(read(states.slice(0, 1), '10000000000000')).toEqual(['2026-12-18T09:02:00.000Z']);
  });

  it('reads SunYou\'s destination leg on the destination\'s clock', () => {
    // SunYou's own feed dates its origin leg "+08:00" and its destination leg
    // "+02:00" for a parcel to Spain, where EcoScooting's own instants agree.
    const parse = (destinationCode?: string) => parseParcelsAppResponse({
      carriers: ['SunYou - Sytrack', 'EcoScooting'], ...(destinationCode ? { destinationCode } : {}), states: [
        { date: '2026-07-14T14:40:24Z', status: 'Delivery Success. Your shipment has been delivered successfully', carrier: 1 },
        { date: '2026-07-14T14:40:24Z', status: 'Delivered', carrier: 0, location: 'Example City' },
        { date: '2026-07-13T18:48:40Z', status: 'Delivery Failed, Reason: Consignee Is Not Available', carrier: 0, location: 'Example Town' },
        { date: '2026-07-12T20:56:13Z', status: 'Hand Over To Last Mile', carrier: 0, location: 'Example Hub' },
        { date: '2026-07-10T05:29:00Z', status: 'Arrived At Destination Country Airport', carrier: 0 },
        { date: '2026-07-09T15:34:00Z', status: 'Departed From Port Of Origin', carrier: 0 },
        { date: '2026-07-06T03:53:06Z', status: 'Pre-Shipment Info Sent To Spain', carrier: 0 },
      ] }, number, identity());
    // EcoScooting's delivery and SunYou's are one scan again, in EcoScooting's words at SunYou's place.
    expect(parse('ES').events?.[0]).toMatchObject({ location: 'Example City' });
    expect(parse('ES').events?.map((scan) => [scan.time, scan.description])).toEqual([
      ['2026-07-14T12:40:24.000Z', 'Delivery Success. Your shipment has been delivered successfully'],
      ['2026-07-13T16:48:40.000Z', 'Delivery Failed, Reason: Consignee Is Not Available'],
      ['2026-07-12T18:56:13.000Z', 'Hand Over To Last Mile'],
      ['2026-07-10T03:29:00.000Z', 'Arrived At Destination Country Airport'],
      ['2026-07-09T07:34:00.000Z', 'Departed From Port Of Origin'],
      ['2026-07-05T19:53:06.000Z', 'Pre-Shipment Info Sent To Spain'],
    ]);
    // A destination with several clocks, or none named, gives that leg only a guess.
    expect(parse('US').events?.slice(1, 4).map((scan) => scan.time)).toEqual([
      '2026-07-13T18:48:40.000Z', '2026-07-12T20:56:13.000Z', '2026-07-10T05:29:00.000Z',
    ]);
    // The delivery office's arrival and the pickup point's readiness are that leg's too.
    const office = (status: string) => parseParcelsAppResponse({ carriers: ['SunYou - Sytrack'], destinationCode: 'ES', states: [
      { date: '2026-07-16T11:15:00Z', status, carrier: 0, location: 'Example Town' },
      { date: '2026-07-06T03:53:06Z', status: 'Pre-Shipment Info Sent To Spain', carrier: 0 },
    ] }, number, identity()).events?.[0]?.time;
    expect(office('Arrived At The Delivery Office')).toBe('2026-07-16T09:15:00.000Z');
    expect(office('Ready For Pickup')).toBe('2026-07-16T09:15:00.000Z');
    // In a destination of several clocks, a town it names there gives its own: Castro's in Chile, three hours behind UTC
    // in December. A place it cannot find there keeps the guess.
    const chile = (location: string) => parseParcelsAppResponse({ carriers: ['SunYou - Sytrack'], destinationCode: 'CL', states: [
      { date: '2026-12-10T11:15:00Z', status: 'Ready For Pickup', carrier: 0, location },
      { date: '2026-11-25T10:00:00Z', status: 'Pre-Shipment Info Sent To Chile', carrier: 0 },
    ] }, number, identity()).events?.[0]?.time;
    expect(chile('CASTRO')).toBe('2026-12-10T14:15:00.000Z');
    expect(chile('Example Hub')).toBe('2026-12-10T11:15:00.000Z');
    // In Russia that leg is on Moscow's clock, whatever the place.
    const russia = parseParcelsAppResponse({ carriers: ['SunYou - Sytrack', 'Russian Post'], destinationCode: 'RU', states: [
      { date: '2026-12-07T11:15:00Z', status: 'Arrived At The Delivery Office', carrier: 0 },
      { date: '2026-12-03T22:30:00Z', status: 'Customs Clearance Completed Successfully', carrier: 0 },
      { date: '2026-11-25T10:00:00Z', status: 'Pre-Shipment Info Sent To Russian Federation', carrier: 0 },
    ] }, number, identity());
    expect(russia.events?.map((scan) => scan.time)).toEqual(['2026-12-07T08:15:00.000Z', '2026-12-03T19:30:00.000Z', '2026-11-25T02:00:00.000Z']);
  });

  it('reads Speedaf\'s scans on China time up to the departing flight, then on the destination\'s', () => {
    // Cainiao's copies of the same scans carry the same digits.
    const parse = (destinationCode: string, departed = true) => parseParcelsAppResponse({
      carriers: ['Speedaf'], destinationCode, states: [
        { date: '2026-07-14T15:12:31Z', status: 'Cause of problem Rescheduled delivery', carrier: 0 },
        { date: '2026-07-14T11:05:10Z', status: 'Customs Clearance Completed', carrier: 0 },
        ...departed ? [{ date: '2026-07-11T20:30:00Z', status: 'Cargo flight departured', carrier: 0 }] : [],
        { date: '2026-07-11T15:40:12Z', status: 'Delivery to the airport', carrier: 0 },
        { date: '2026-07-09T14:22:05Z', status: 'Example warehouse, order has been received', carrier: 0 },
      ] }, number, identity()).events?.map((scan) => scan.time);
    expect(parse('RE')).toEqual([
      '2026-07-14T11:12:31.000Z', '2026-07-14T07:05:10.000Z', '2026-07-11T12:30:00.000Z', '2026-07-11T07:40:12.000Z', '2026-07-09T06:22:05.000Z',
    ]);
    expect(parse('NG')?.slice(0, 2)).toEqual(['2026-07-14T14:12:31.000Z', '2026-07-14T10:05:10.000Z']);
    // Without the flight, every scan is still in China.
    expect(parse('NG', false)?.slice(0, 2)).toEqual(['2026-07-14T07:12:31.000Z', '2026-07-14T03:05:10.000Z']);
  });

  it('reads Cainiao\'s copies in a Speedaf reply on Speedaf\'s clocks, either side of the departing flight', () => {
    // Cainiao's "Arrived at linehaul office" has the digits of Speedaf's "Cargo flight arrived" in the destination.
    const result = parseParcelsAppResponse({ carriers: ['Speedaf', 'Cainiao'], destinationCode: 'RE', states: [
      { date: '2026-07-14T09:30:00Z', status: 'Arrived at linehaul office', carrier: 1 },
      { date: '2026-07-14T09:30:00Z', status: 'Cargo flight arrived', carrier: 0 },
      { date: '2026-07-11T20:30:00Z', status: 'Cargo flight departured', carrier: 0 },
      { date: '2026-07-09T14:22:05Z', status: 'Order received successfully', carrier: 1 },
    ] }, number, identity(), 'Africa/Lagos');
    expect(result.events?.map((scan) => [scan.description, scan.time])).toEqual(expect.arrayContaining([
      ['Arrived at linehaul office', '2026-07-14T05:30:00.000Z'],
      ['Order received successfully', '2026-07-09T06:22:05.000Z'],
    ]));
  });

  it('reads Cainiao\'s copies of YFH\'s scans, which keep the seconds YFH leaves out, on YFH\'s clock', () => {
    // Live shape: YFH writes its scans to the minute with a place, Cainiao the same digits to the
    // second with none. Cainiao's own tracker gives them GMT+08:00; read on ParcelsApp's UTC
    // label they came eight hours after YFH's.
    const states = [
      { date: '2026-10-29T12:11:55Z', status: 'Customs clearance in progress', carrier: 0 },
      { date: '2026-10-29T12:11:00Z', status: 'Customs clearance in progress', carrier: 1, location: 'France' },
      { date: '2026-10-24T16:04:25Z', status: 'Shipment departed from facility', carrier: 0 },
      { date: '2026-10-24T16:04:00Z', status: 'Shipment departed from sorting center', carrier: 1, location: 'Example, China' },
      { date: '2026-10-23T18:51:18Z', status: 'Shipment picked up', carrier: 0 },
      { date: '2026-10-23T18:51:00Z', status: 'Shipment picked up', carrier: 1, location: 'Example, China' },
    ];
    const parse = (rows: typeof states) => parseParcelsAppResponse({ carriers: ['Cainiao', 'YFH'], destinationCode: 'FR', states: rows },
      number, identity()).events?.map((scan) => [scan.time, scan.location ?? null]);
    // The departure's wording differs; it takes the clock of Cainiao's copies around it.
    expect(parse(states)).toEqual([
      ['2026-10-29T04:11:55.000Z', null], ['2026-10-29T04:11:00.000Z', 'France'],
      ['2026-10-24T08:04:25.000Z', null], ['2026-10-24T08:04:00.000Z', 'Example, China'],
      ['2026-10-23T10:51:18.000Z', null], ['2026-10-23T10:51:00.000Z', 'Example, China'],
    ]);
    // A scan at another minute, or one with seconds of its own, is no copy to the minute.
    expect(parse([states[0]!, { ...states[1]!, date: '2026-10-29T12:12:00Z' }])?.[0]).toEqual(['2026-10-29T12:11:55.000Z', null]);
    expect(parse([states[0]!, { ...states[1]!, date: '2026-10-29T12:11:30Z' }])?.[0]).toEqual(['2026-10-29T12:11:55.000Z', null]);
  });

  it('reads China Post\'s scans in China, and those no place dates, on Beijing\'s clock', () => {
    // 17TRACK's copies of the same scans carry "+08:00"; ParcelsApp labels the digits UTC.
    const result = parseParcelsAppResponse({ carriers: ['China Post'], states: [
      { date: '2026-07-03T09:12:12Z', status: 'In transit', carrier: 0, location: 'Example Town ENG GB AB1' },
      { date: '2026-07-01T10:10:00Z', status: '启运【HK】', carrier: 0, location: 'HK' },
      { date: '2026-06-29T23:01:26Z', status: 'Customs clearance completed', carrier: 0, location: 'Shenzhen' },
      { date: '2026-06-28T21:40:07Z', status: 'Departed from sorting center', carrier: 0, location: 'Example City, Guangdong' },
      { date: '2026-06-28T10:05:16Z', status: 'China Post has received the mail', carrier: 0, location: '示例市 12345678' },
      { date: '2026-06-28T01:00:00Z', status: 'Electronic information received', carrier: 0 },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-07-03T01:12:12.000Z', // a place it cannot tell
      '2026-07-01T02:10:00.000Z', // Hong Kong
      '2026-06-29T15:01:26.000Z', // a mainland city alone
      '2026-06-28T13:40:07.000Z',
      '2026-06-28T02:05:16.000Z',
      '2026-06-27T17:00:00.000Z', // no place
    ]);
    // A place the steps date keeps its own clock.
    expect(parseParcelsAppResponse({ carriers: ['China Post'], states: [
      { date: '2026-07-04T09:12:12Z', status: 'Arrived', carrier: 0, location: 'Example Town, United Kingdom' },
    ] }, number, identity()).events?.map((scan) => scan.time)).toEqual(['2026-07-04T08:12:12.000Z']);
  });

  it('reads China Post\'s copies of the destination post\'s scans on the destination\'s clock', () => {
    // UPU's copies at the destination's office of exchange have the same digits.
    const states = [
      { date: '2026-08-26T16:19:00Z', status: 'Successfully delivered', carrier: 0, location: '哥伦' },
      { date: '2026-08-25T13:26:00Z', status: 'Departed from 境外经转局', carrier: 0 },
      { date: '2026-08-25T12:44:00Z', status: 'Arrive at the place of destination', carrier: 0 },
    ];
    const parse = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['China Post'], originCode: 'CN', destinationCode, states },
      number, identity()).events?.map((scan) => scan.time ?? `wall ${scan.local_time}`);
    expect(parse('CO')).toEqual(['2026-08-26T21:19:00.000Z', '2026-08-25T18:26:00.000Z', '2026-08-25T04:44:00.000Z']);
    // Australia has several clocks: its scans keep their wall clock, and "哥伦" names no other destination.
    expect(parse('AU')).toEqual(['2026-08-26T08:19:00.000Z', 'wall 2026-08-25T13:26:00.000', '2026-08-25T04:44:00.000Z']);
  });

  it("reads China Post's copies of rows the destination post placed by its office in its own script on that town's clock", () => {
    const times = parseParcelsAppResponse({ carriers: ['China Post'], originCode: 'CN', destinationCode: 'KZ', states: [
      { date: '2026-12-12T00:00:00Z', status: 'In transit', carrier: 0, location: 'Алматы 10' },
      { date: '2026-12-05T00:00:00Z', status: 'In transit', carrier: 0, location: 'Москва 44' },
      { date: '2026-11-25T22:24:59Z', status: 'Departure from processing center', carrier: 0, location: '阿拉木图' },
    ] }, number, identity()).events?.map((scan) => [scan.time, scan.time_zone]);
    // Kazpost's and Russian Post's day scans at midnight on their towns' clocks, as 17TRACK reads them; Almaty in Chinese is China Post's own.
    expect(times).toEqual([
      ['2026-12-11T19:00:00.000Z', 'Asia/Almaty'],
      ['2026-12-04T21:00:00.000Z', 'Europe/Moscow'],
      ['2026-11-25T14:24:59.000Z', 'Asia/Shanghai'],
    ]);
  });

  it("reads China Post's English copies of the destination post's scans by their place or their twin", () => {
    // UPU dates its scan at a US ZIP Code on that office's clock, and China Post's copy has its digits.
    const times = (destinationCode: string, carriers: string[], states: Record<string, unknown>[]) => parseParcelsAppResponse(
      { carriers, originCode: 'CN', destinationCode, states }, number, identity()).events?.map((scan) => scan.time ?? `wall ${scan.local_time}`);
    expect(times('US', ['China Post', 'Universal Postal Union'], [
      { date: '2026-09-17T11:25:00Z', status: 'Delivered', carrier: 0, location: 'Delivered' },
      { date: '2026-09-17T11:25:00Z', status: 'Final delivery', carrier: 1, location: '12345' },
      { date: '2026-09-17T06:10:00Z', status: 'Out for Delivery', carrier: 0, location: 'EXAMPLE CITY, NY 12345' },
      { date: '2026-09-15T04:44:00Z', status: 'Arrive at the place of destination', carrier: 0 },
    ])).toEqual(['2026-09-17T15:25:00.000Z', 'wall 2026-09-17T06:10:00.000', '2026-09-14T20:44:00.000Z']);
    // New Zealand Post's own delivery has the minute of China Post's copy at its own code.
    expect(times('NZ', ['China Post', 'New Zealand Post'], [
      { date: '2026-10-14T12:50:32Z', status: 'Your item has been delivered', carrier: 1 },
      { date: '2026-10-14T12:50:00Z', status: 'Final delivery', carrier: 0, location: 'XYZ' },
      { date: '2026-10-12T10:00:00Z', status: 'Arrive at the place of destination', carrier: 0, location: 'XYZ' },
    ])).toEqual(['2026-10-13T23:50:32.000Z', '2026-10-13T23:50:00.000Z', '2026-10-12T02:00:00.000Z']);
    // Elsewhere a ZIP Code is no US office's, and China Post's copy keeps China's clock.
    expect(times('DE', ['China Post', 'Universal Postal Union'], [
      { date: '2026-09-17T11:25:00Z', status: 'Delivered', carrier: 0, location: 'Delivered' },
      { date: '2026-09-17T11:25:00Z', status: 'Final delivery', carrier: 1, location: '12345' },
    ])?.at(-1)).toBe('2026-09-17T03:25:00.000Z');
    // China Post's own lines for its scans in the destination keep its clock: its tracker gives them "+08:00".
    expect(times('FR', ['China Post'], [
      { date: '2026-11-01T07:29:00Z', status: '邮件到达处理中心【FR Example FR】', carrier: 0, location: 'France' },
      { date: '2026-10-31T15:03:00Z', status: 'Customs clearance completed in FR', carrier: 0, location: 'France' },
      { date: '2026-10-30T09:00:00Z', status: 'Arrive at the place of destination', carrier: 0, location: 'France' },
    ])).toEqual(['2026-10-31T23:29:00.000Z', '2026-10-31T07:03:00.000Z', '2026-10-30T08:00:00.000Z']);
    // Its trunk transit too, as 17TRACK's "+08:00" copy has it.
    expect(times('ES', ['China Post'], [
      { date: '2026-10-27T03:17:52Z', status: '干线中转', carrier: 0, location: 'Spain' },
    ])).toEqual(['2026-10-26T19:17:52.000Z']);
  });

  it("shows China Post's Chinese labels in English, staged as the Chinese was, with the place the label names where none is given", () => {
    const scans = parseParcelsAppResponse({ carriers: ['China Post', 'Example Line'], originCode: 'CN', destinationCode: 'FR', states: [
      { date: '2026-11-01T07:29:00Z', status: '邮件到达处理中心【FR Example FR】', carrier: 0, location: 'France' },
      { date: '2026-11-01T03:10:00Z', status: '邮件离开处理中心【FR Example FR】', carrier: 0, location: 'France' },
      { date: '2026-10-29T09:00:00Z', status: '启运【香港】', carrier: 0 },
      { date: '2026-10-28T09:00:00Z', status: '邮件到达处理中心【示例】', carrier: 1, location: 'Example' },
    ] }, number, identity()).events?.map(({ description, location, stage }) => [description, location, stage]);
    expect(scans).toEqual([
      ['Arrival at processing center', 'France', 'in_transit'],
      ['Departure from processing center', 'France', 'in_transit'],
      [expect.any(String), '香港', 'in_transit'],
      // Another carrier's row keeps its words.
      ['邮件到达处理中心【示例】', 'Example', 'in_transit'],
    ]);
    expect(scans?.[2]?.[0]).not.toMatch(/\p{Script=Han}/u);
  });

  it("dates UPU's scans at an office the destination's code names by the office's place", () => {
    // 4-72 dates the delivery UPU copies at such an office at the same digits, as China Post's copy has them.
    const parse = (destinationCode: string, location: string) => dateLocalClocks('parcelsapp', parseParcelsAppResponse({
      carriers: ['China Post', 'Universal Postal Union'], originCode: 'CN', destinationCode, states: [
        { date: '2026-08-26T16:19:00Z', status: 'Successfully delivered', carrier: 0, location: '哥伦' },
        { date: '2026-08-26T16:19:00Z', status: 'Entrega final', carrier: 1, location },
      ] }, number, identity())).events?.find((scan) => scan.description === 'Entrega final')?.time;
    expect(parse('CO', 'COQQQA')).toBe('2026-08-26T16:19:00-05:00');
    // A town's name is no office: "MADRID" on a parcel to Morocco is in Madrid.
    expect(parse('MA', 'MADRID')).toBe('2026-08-26T16:19:00+02:00');
    // Elsewhere the code keeps ParcelsApp's label.
    expect(parse('ES', 'COQQQA')).toBe('2026-08-26T16:19:00.000Z');
  });

  it('reads CTT\'s copies on the clock of each side of the border, which its offices of exchange tell', () => {
    // CTT's own tracker and Royal Mail's offsets give the same scans these digits, on each place's clock.
    const times = (originCode: string, destinationCode: string, states: Record<string, unknown>[]) => parseParcelsAppResponse({
      carriers: ['Portugal Post - Portugal CTT'], originCode, destinationCode, states,
    }, number, identity()).events?.map((scan) => scan.time);
    expect(times('GB', 'PT', [
      { date: '2026-09-14T10:21:17Z', status: 'In transit. Arrived at the destination country.', carrier: 0, location: 'PTLISE - (CTC) LISBON CUSTOMS' },
      { date: '2026-09-14T08:48:52Z', status: 'In transit. Arrived at the destination country.', carrier: 0, location: 'PTLISB - (OUTRO) LISBON PROV' },
      { date: '2026-09-09T05:05:00Z', status: 'In transit. Forwarded to the destination country.', carrier: 0, location: 'GBLALA - (OUTRO) EXAMPLE HWDC' },
      { date: '2026-09-08T19:26:00Z', status: 'Accepted. The shipment has been accepted.', carrier: 0, location: 'EXAMPLE MC' },
    ])).toEqual(['2026-09-14T09:21:17.000Z', '2026-09-14T07:48:52.000Z', '2026-09-09T04:05:00.000Z', '2026-09-08T18:26:00.000Z']);
    // Bound abroad, a scan after the last at a Portuguese office is the destination post's.
    expect(times('PT', 'FR', [
      { date: '2026-09-16T11:40:00Z', status: 'Delivered.', carrier: 0, location: 'EXAMPLE TOWN' },
      { date: '2026-09-14T08:48:52Z', status: 'In transit. Left the origin country.', carrier: 0, location: 'PTLISB - (OUTRO) LISBON PROV' },
      { date: '2026-09-13T12:30:00Z', status: 'Accepted.', carrier: 0, location: 'EXAMPLE PLACE' },
    ])).toEqual(['2026-09-16T09:40:00.000Z', '2026-09-14T07:48:52.000Z', '2026-09-13T11:30:00.000Z']);
    // From Spain, a CTT Express agency's scan is on Madrid's clock and a CTT sorting centre's on Lisbon's.
    expect(times('ES', 'PT', [
      { date: '2026-10-28T03:17:09Z', status: 'Chegou ao centro operacional', carrier: 0, location: '9999999 - (CO) C.O. EXAMPLE' },
      { date: '2026-10-27T11:00:05Z', status: 'Chegou ao centro operacional', carrier: 0, location: '009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO' },
    ])).toEqual(['2026-10-28T03:17:09.000Z', '2026-10-27T10:00:05.000Z']);
  });

  it('reads Royal Mail\'s relays of its partners\' scans abroad on Central European time in summer and UTC in winter', () => {
    // In summer La Poste's own scans have the digits of Royal Mail's in France, and CTT's are an hour less in Portugal;
    // in winter La Poste's come an hour after Royal Mail's.
    const times = (destinationCode: string, states: Record<string, unknown>[]) => parseParcelsAppResponse({
      carriers: ['Royal Mail'], originCode: 'GB', destinationCode, states,
    }, number, identity()).events?.map((scan) => scan.time);
    const scan = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    expect(times('PT', [
      scan('2026-07-23T11:24:00Z', 'Your item is currently with Customs in the destination country', 'EXAMPLE CSI'),
      scan('2026-07-21T11:24:00Z', 'Your item is currently with Customs in the destination country.'),
      scan('2026-07-21T10:05:00Z', 'Item Received', 'Portugal'),
      scan('2026-07-17T04:12:09Z', 'Item Leaving the UK', 'EXAMPLE HWDC'),
      scan('2026-07-16T18:40:00Z', 'Item Received', 'Example MC'),
    ])).toEqual(['2026-07-23T09:24:00.000Z', '2026-07-21T09:24:00.000Z', '2026-07-21T08:05:00.000Z', '2026-07-17T03:12:09.000Z', '2026-07-16T17:40:00.000Z']);
    for (const [hub, instant] of [['Paris Hub', '09:24'], ['London Hub', '10:24']]) {
      expect(times('FR', [scan('2026-07-21T11:24:00Z', 'With customs in the destination country', hub)]))
        .toEqual([`2026-07-21T${instant}:00.000Z`]);
    }
    expect(times('FR', [scan('2026-07-21T19:30:00Z', 'Item has left the overseas International Processing Centre', 'EXAMPLE IPC, France')]))
      .toEqual(['2026-07-21T17:30:00.000Z']);
    expect(times('FR', [scan('2026-11-05T17:54:00Z', 'Item Received', 'EXAMPLE IPC, France')])).toEqual(['2026-11-05T17:54:00.000Z']);
    // Swiss Post's scans keep Swiss time in winter too.
    expect(times('CH', [scan('2026-11-05T21:00:00Z', 'Your item is currently with Customs in the destination country', 'EXAMPLE 1'),
      scan('2026-11-05T11:15:00Z', 'Item Received', 'EXAMPLE 1, Switzerland')])).toEqual(['2026-11-05T20:00:00.000Z', '2026-11-05T10:15:00.000Z']);
    expect(parseParcelsAppResponse({ carriers: ['Parcelforce'], originCode: 'GB', destinationCode: 'FR',
      states: [scan('2026-07-21T19:30:00Z', 'Item Received', 'EXAMPLE IPC, France')] }, number, identity()).events?.[0]?.time)
      .toBe('2026-07-21T17:30:00.000Z');
    // Beyond Europe the label is on London time: the South African post's own clock gives these scans the same instants.
    expect(times('ZA', [
      scan('2026-10-20T23:07:00Z', 'Released from Customs', 'South Africa'),
      scan('2026-10-20T22:55:00Z', 'Your item is currently with Customs in the destination country', 'EXAMPLE EMS'),
      scan('2026-10-20T22:54:00Z', 'Item Received', 'EXAMPLE EMS, South Africa'),
    ])).toEqual(['2026-10-20T22:07:00.000Z', '2026-10-20T21:55:00.000Z', '2026-10-20T21:54:00.000Z']);
    // Bound for the UK, a customs scan with no place is Royal Mail's own, at home, as are the Crown Dependencies'.
    expect(times('GB', [
      scan('2026-07-21T11:24:00Z', 'Your item is currently with Customs in the destination country.'),
      scan('2026-07-20T09:02:00Z', 'Item Received', 'Jersey'),
    ])).toEqual(['2026-07-21T10:24:00.000Z', '2026-07-20T08:02:00.000Z']);
  });

  it('reads Royal Mail\'s rows at its US partner\'s offices on their wall clock, and USPS\'s inbound customs in the US', () => {
    // USPS dates its receipt at its international service centre at 07:39 and its release from customs at 19:04, Los Angeles
    // time; Royal Mail labels the same scans with Eastern standard time, at 12:39 and 00:04 UK time.
    const scan = (carrier: number, date: string, status: string, location?: string) => ({ carrier, date, status, ...(location ? { location } : {}) });
    const states = [
      scan(1, '2026-11-19T22:28:00Z', 'Departed USPS Regional Facility', 'EXAMPLE CITY CA DISTRIBUTION CENTER'),
      scan(1, '2026-11-19T20:58:00Z', 'Arrived at USPS Regional Facility', 'EXAMPLE CITY CA DISTRIBUTION CENTER'),
      scan(0, '2026-11-20T00:04:00Z', 'Released from Customs', 'United States of America'),
      scan(0, '2026-11-19T22:01:00Z', 'Item received at Sorting Office', 'Los Angeles, United States of America'),
      scan(1, '2026-11-19T19:04:00Z', 'Inbound Out of Customs'),
      scan(0, '2026-11-19T12:38:00Z', 'Your item is currently with Customs in the destination country', 'ISC EXAMPLE CITY CA (USPS)'),
      scan(0, '2026-11-18T12:39:00Z', 'Item Received', 'ISC EXAMPLE CITY CA (USPS), United States of America'),
      scan(0, '2026-11-17T03:34:00Z', 'Item Leaving the UK'),
      scan(1, '2026-11-17T03:34:00Z', 'Departed', 'UNITED KINGDOM'),
    ];
    const clocks = (feed: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['Royal Mail', 'USPS'], originCode: 'GB',
      destinationCode: 'US', states: feed }, number, identity(), 'Europe/London').events?.map((event) => [event.time, event.time_zone, event.time_zone_basis]);
    expect(clocks(states)).toEqual([
      ['2026-11-20T06:28:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-11-20T04:58:00.000Z', 'America/Los_Angeles', 'place'],
      // A row that names only the country takes the clock Royal Mail's rows place there; USPS's customs scan, which names
      // none, borrows only a US scan's, not that of its departure from the UK.
      ['2026-11-20T03:04:00.000Z', 'America/Los_Angeles', 'neighbour'],
      ['2026-11-20T03:04:00.000Z', 'America/Los_Angeles', 'neighbour'],
      ['2026-11-20T01:01:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-11-19T15:38:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-11-18T15:39:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-11-17T03:34:00.000Z', 'Europe/London', 'carrier'],
      ['2026-11-17T03:34:00.000Z', 'Europe/London', 'place'],
    ]);
    // With no row placing the country, Royal Mail's keeps the wall clock.
    expect(parseParcelsAppResponse({ carriers: ['Royal Mail'], originCode: 'GB', destinationCode: 'US', states: [states[2]!] }, number, identity(),
      'Europe/London').events?.map((event) => [event.time, event.local_time])).toEqual([[undefined, '2026-11-19T19:04:00.000']]);
    // So does a row in Australia, labelled with central Australia's standard time: Australia Post's arrival at customs at
    // 10:04 Sydney summer time came at 00:34 UK time.
    expect(parseParcelsAppResponse({ carriers: ['Royal Mail'], originCode: 'GB', destinationCode: 'AU',
      states: [scan(0, '2026-11-18T00:34:00Z', 'Item Received', 'Australia')] }, number, identity(), 'Europe/London')
      .events?.map((event) => [event.time, event.local_time])).toEqual([[undefined, '2026-11-18T10:04:00.000']]);
  });

  it("reads Interpost's import declaration and clearance on a Pitney Bowes parcel on the clock of the country they name", () => {
    // Pitney Bowes's own adapter reads them there; TrackYourParcel's copies name no country and take Pitney Bowes's.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const states = [
      scan('2026-10-22T12:42:00Z', 'B2C ClearanceStatus4', 0, 'NL'),
      scan('2026-10-22T12:42:00Z', 'B2C Clearance 4. Customs Import cleared', 1),
      scan('2026-10-21T09:55:00Z', 'Customs Clearance', 0, 'IT'),
      scan('2026-10-21T09:55:00Z', 'Customs Clearance. Customs Import submitted', 1),
      scan('2026-10-21T08:10:00Z', 'Shipped from Global Shipping Center to Destination', 0, 'Example Town, Exampleshire, GB'),
    ];
    const times = (rows: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['Pitney Bowes', 'TrackYourParcel'], states: rows },
      number, identity(), 'Europe/London').events?.map((event) => [event.description, event.time]);
    expect(times(states)).toEqual([
      ['B2C ClearanceStatus4', '2026-10-22T10:42:00.000Z'],
      ['Customs Import cleared', '2026-10-22T10:42:00.000Z'],
      ['Customs Clearance', '2026-10-21T07:55:00.000Z'],
      ['Customs Clearance. Customs Import submitted', '2026-10-21T07:55:00.000Z'],
      ['Shipped from Global Shipping Center to Destination', '2026-10-21T07:10:00.000Z'],
    ]);
    // A copy with no Pitney Bowes copy at the same minute, or one naming no country alone, is read as before.
    expect(times([states[1]!, { ...states[2]!, location: 'Example Town, Exampleshire, GB' }])).toEqual([
      ['Customs Import cleared', '2026-10-22T11:42:00.000Z'],
      ['Customs Clearance', '2026-10-21T08:55:00.000Z'],
    ]);
  });

  it("reads Pitney Bowes's unplaced platform scans and postal relays as its own adapter does, and TrackYourParcel's copies with them", () => {
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const hub = 'Example Town, Exampleshire, GB';
    const read = (states: Record<string, unknown>[], destinationCode?: string) => parseParcelsAppResponse({
      carriers: ['Pitney Bowes', 'TrackYourParcel'], originCode: 'GB', ...(destinationCode ? { destinationCode } : {}), states,
    }, number, identity(), 'Europe/London').events?.map((event) => [event.description, event.time ?? event.local_time]);
    // Each platform scan is at the instant of the hub's processing; the hand-over is on a fixed UTC+2, in winter too.
    const platform = (day: string, hub1: string, hub0: string, handOver: string) => [
      scan(`${day}T${handOver}:00Z`, 'Interpost handed item over to postal company', 0),
      scan(`${day}T${handOver}:00Z`, 'Shipped. Departure to country of destination', 1),
      scan(`${day}T${hub1}:00Z`, 'Processing at Shipping Center', 0, hub),
      scan(`${day}T${hub0}:00Z`, 'Item processed at Interpost', 0),
      scan(`${day}T${hub0}:00Z`, 'Ready to Ship. FML label requested', 1),
    ];
    expect(read(platform('2026-05-11', '08:58', '07:58', '09:58'))).toEqual([
      ['Interpost handed item over to postal company', '2026-05-11T07:58:00.000Z'],
      ['Shipped. Departure to country of destination', '2026-05-11T07:58:00.000Z'],
      ['Processing at Shipping Center', '2026-05-11T07:58:00.000Z'],
      ['Item processed at Interpost', '2026-05-11T07:58:00.000Z'],
      ['Ready to Ship. FML label requested', '2026-05-11T07:58:00.000Z'],
    ]);
    expect(read(platform('2026-01-06', '13:14', '13:14', '15:14'))?.map(([, time]) => time)).toEqual(Array(5).fill('2026-01-06T13:14:00.000Z'));
    // The destination post's scans it relays are on that post's clock: Rome's for a parcel bound for Italy.
    const relays = [
      scan('2026-05-21T14:48:00Z', 'Item has been delivered', 0),
      scan('2026-05-21T13:41:00Z', 'Parcel is out for delivery', 0),
      scan('2026-05-21T13:41:00Z', 'Out for Delivery. Example caption', 1),
    ];
    expect(read(relays, 'IT')).toEqual([
      ['Item has been delivered', '2026-05-21T12:48:00.000Z'],
      ['Parcel is out for delivery', '2026-05-21T11:41:00.000Z'],
      ['Out for Delivery. Example caption', '2026-05-21T11:41:00.000Z'],
    ]);
    // Bound for no single clock, they keep their wall clock, as Pitney Bowes's own adapter does.
    expect(read(relays)).toEqual([
      ['Item has been delivered', '2026-05-21T14:48:00.000'],
      ['Parcel is out for delivery', '2026-05-21T13:41:00.000'],
      ['Out for Delivery. Example caption', '2026-05-21T13:41:00.000'],
    ]);
  });

  it('reads the South African post\'s and EMS\'s copies of a UK parcel\'s scans on the clock where each happened', () => {
    // Parcelforce's labels are London's; SAPO's and EMS's copies are the wall clock of the office that scanned.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const parsed = parseParcelsAppResponse({ carriers: ['South Africa Post Office', 'Parcelforce', 'EMS'], originCode: 'GB', destinationCode: 'ZA', states: [
      scan('2026-07-22T00:00:00Z', 'Estimated delivery', 0),
      scan('2026-07-21T01:09:00+00:00', 'Departed from destination import office', 2, 'Example City'),
      scan('2026-07-21T00:07:00+00:00', 'Released from import customs', 2),
      scan('2026-07-20T23:58:00+00:00', 'Held at destination import office', 2),
      scan('2026-07-20T23:55:00+00:00', 'Presented to import customs', 2),
      scan('2026-07-20T23:55:00+00:00', 'Held for customs inspection', 2),
      scan('2026-07-20T23:54:00Z', 'Arrival at inward office of exchange', 0, 'EXAMPLE EMS, South Africa'),
      scan('2026-07-20T23:54:00+00:00', 'Arrived at destination import office', 2, 'Example City'),
      scan('2026-07-20T22:54:00Z', 'Item Received', 1, 'EXAMPLE EMS, South Africa'),
      scan('2026-07-16T01:48:06Z', 'Item Leaving the UK', 1, 'EXAMPLE HWDC'),
      scan('2026-07-16T01:48:00Z', 'Departure from outward office of exchange', 0, 'EXAMPLE HWDC, United Kingdom'),
      scan('2026-07-16T01:48:00+00:00', 'Departed from export office', 2, 'Example Town'),
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.time])).toEqual([
      ['Departed from destination import office', '2026-07-20T23:09:00.000Z'],
      ['Released from import customs', '2026-07-20T22:07:00.000Z'],
      ['Held at destination import office', '2026-07-20T21:58:00.000Z'],
      ['Presented to import customs', '2026-07-20T21:55:00.000Z'],
      ['Held for customs inspection', '2026-07-20T21:55:00.000Z'],
      // EMS's copies of the post's own office of exchange scans at their instant are those scans.
      ['Arrival at inward office of exchange', '2026-07-20T21:54:00.000Z'],
      ['Item Received', '2026-07-20T21:54:00.000Z'],
      ['Item Leaving the UK', '2026-07-16T00:48:06.000Z'],
      ['Departure from outward office of exchange', '2026-07-16T00:48:00.000Z'],
    ]);
    // ParcelsApp's forecast is no scan: it neither dates the reply nor names its status.
    expect(parsed.last_status_text).toBe('Departed from destination import office');
  });

  it("keeps one scan of a UPU event that the postal feeds and the post give at the same instant", () => {
    // Live shape: a parcel from Mexico to Colombia, its exchange office scans from UPU, EMS and Correos de México.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const events = parseParcelsAppResponse({ carriers: ['Universal Postal Union', 'EMS', 'Mexico Post'], originCode: 'MX', destinationCode: 'CO', states: [
      scan('2026-11-13T20:15:00Z', 'Held by customs', 0, 'EXAMPLE OFFICE, Colombia'),
      scan('2026-11-13T20:15:00Z', 'Item presented to import Customs', 0, 'EXAMPLE OFFICE, Colombia'),
      scan('2026-11-13T20:15:00+00:00', 'Presented to import customs', 1, 'Bogotá'),
      scan('2026-11-13T20:15:00+00:00', 'Held for customs inspection', 1),
      scan('2026-11-13T20:10:00Z', 'Arrived at sorting center in destination country', 0, 'EXAMPLE OFFICE, Colombia'),
      scan('2026-11-13T20:10:00+00:00', 'Arrived at destination import office', 1, 'Bogotá'),
      scan('2026-10-23T08:36:00Z', 'Piece deposited in a bag and sent to the destination country office.', 2, 'Example Office, Mexico City'),
      scan('2026-10-23T08:36:00+00:00', 'Departed from export office', 1, 'Ciudad de México'),
      scan('2026-10-23T08:36:00Z', 'Departed country of origin', 0, 'EXAMPLE EMS, Mexico'),
      scan('2026-10-22T07:33:00Z', 'In the international exchange area towards the destination country, processing', 2, 'Example Office, Mexico City'),
      scan('2026-10-22T07:33:00Z', 'Arrived at international sorting center in country of origin', 0, 'EXAMPLE EMS, Mexico'),
      scan('2026-10-22T07:33:00+00:00', 'Arrived at export office', 1, 'Ciudad de México'),
    ] }, number, identity()).events?.map(({ description, time }) => [description, time]);
    // The post's own row stands for its event, else the first placed; another event at the minute stays.
    expect(events).toEqual([
      ['Held by customs', '2026-11-14T01:15:00.000Z'],
      ['Item presented to import Customs', '2026-11-14T01:15:00.000Z'],
      ['Arrived at sorting center in destination country', '2026-11-14T01:10:00.000Z'],
      ['Piece deposited in a bag and sent to the destination country office.', '2026-10-23T14:36:00.000Z'],
      ['In the international exchange area towards the destination country, processing', '2026-10-22T13:33:00.000Z'],
    ]);
  });

  it("keeps a step dated by its day alone beside another network's scan of that day, which is another movement", () => {
    const read = (usps: string) => parseParcelsAppResponse({ carriers: ['UPS', 'USPS'], states: [
      { date: usps, status: 'Arrived at USPS Facility', carrier: 1, location: 'EXAMPLE CITY CA DISTRIBUTION CENTER' },
      { date: '2026-11-06T00:00:00Z', status: 'Departed Shipping Partner Facility, EXAMPLE CITY, CA 12345', carrier: 0, location: 'EXAMPLE CITY, CA 12345' },
      { date: '2026-11-05T04:43:00Z', status: 'Processing at UPS Facility', carrier: 0, location: 'EXAMPLE CITY, CA, US' },
    ] }, number, identity(), null, Date.parse('2026-11-09T18:00:00Z')).events?.map((scan) => scan.description);
    const scans = ['Arrived at USPS Facility', 'Departed Shipping Partner Facility', 'Processing at UPS Facility'];
    expect(read('2026-11-07T14:43:00Z')).toEqual(scans);
    expect(read('2026-11-06T14:43:00Z')).toEqual(scans);
  });

  it('reads a scan filed under two networks at the same digits once, on one clock', () => {
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const read = (carriers: string[], destinationCode: string, states: object[]) => parseParcelsAppResponse({ carriers, originCode: 'CN', destinationCode, states }, number, identity())
      .events?.map(({ description, time, local_time }) => [description, time ?? local_time]);
    const notice = 'The sender has notified us that a parcel is on its way to our terminal';
    const outbound = scan('2026-10-03T09:12:31Z', 'Yanwen facility - Outbound', 0);
    // Bring's notice: Oslo's clock, the destination's, whichever copy comes first.
    for (const order of [[0, 1], [1, 0]]) {
      expect(read(['Yanwen Logistics', 'Bring'], 'NO', [...order.map((carrier) => scan('2026-10-04T10:21:43Z', notice, carrier)), outbound])).toEqual([
        [notice, '2026-10-04T08:21:43.000Z'], ['Yanwen facility - Outbound', '2026-10-03T01:12:31.000Z']]);
    }
    // Posten's notices under Yanwen alone, with no copy of Posten's own beside them, are on Oslo's clock too.
    const instructions = 'Delivery instructions are provided by the recipient';
    expect(read(['Yanwen Logistics'], 'NO', [scan('2026-10-04T10:21:46Z', instructions, 0), scan('2026-10-04T10:21:43Z', notice, 0), outbound])).toEqual([
      [instructions, '2026-10-04T08:21:46.000Z'], [notice, '2026-10-04T08:21:43.000Z'], ['Yanwen facility - Outbound', '2026-10-03T01:12:31.000Z']]);
    // An arrival abroad: Yanwen's copy claims no instant, the other line's takes China's clock.
    expect(read(['WMYC', 'Yanwen Logistics'], 'CA', [
      ...[0, 1].map((carrier) => scan('2026-10-05T20:35:00Z', 'Port of destination - Arrival', carrier)), { ...outbound, carrier: 1 },
    ])).toEqual([['Port of destination - Arrival', '2026-10-05T20:35:00.000'], ['Yanwen facility - Outbound', '2026-10-03T01:12:31.000Z']]);
    // The network that the words name.
    expect(read(['Bring', 'Yanwen Logistics'], 'NO', [{ ...outbound, carrier: 0 }, { ...outbound, carrier: 1 }]))
      .toEqual([['Yanwen facility - Outbound', '2026-10-03T01:12:31.000Z']]);
    // Two places at the same digits are two scans.
    expect(read(['Yanwen Logistics', 'Bring'], 'NO', [scan('2026-10-04T10:21:00Z', 'Arrived at facility', 0, 'Shenzhen, China'), scan('2026-10-04T10:21:00Z', 'Arrived at facility', 1, 'Oslo, Norway')]))
      .toHaveLength(2);
  });

  it("leaves out the markup of a relayed label and keeps the text it marks", () => {
    // Bring Denmark's hand-in links the parcel shop it names; ParcelsApp relays the link as HTML.
    const result = parseParcelsAppResponse({ carriers: ['Bring'], originCode: 'DK', destinationCode: 'DK', states: [{
      date: '2026-11-13T17:43:18Z', carrier: 0, location: 'Example Town',
      status: 'Shipment has been handed in to <a title="see where you may find Example parcel shop and kiosk" '
        + 'href="https://www.example.com/shop?id=1" >Example parcel shop and kiosk</a>.',
    }] }, number, identity());
    expect(result.events?.[0]).toMatchObject({ description: 'Shipment has been handed in to Example parcel shop and kiosk.', stage: 'accepted' });
    expect(result.current_stage).toBe('accepted');
  });

  it("reads Correos de México's copies of 4-72's scans in Colombia back to 4-72's clock", () => {
    // Correos de México shows 4-72's wall clock as UTC on Mexico City's clock: its arrival and customs inspection
    // came six hours before UPU's copies of them, which carry 4-72's digits.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const events = parseParcelsAppResponse({ carriers: ['Universal Postal Union', 'Mexico Post'], originCode: 'MX', destinationCode: 'CO', states: [
      scan('2026-11-13T20:10:00Z', 'Arrived at sorting center in destination country', 0, 'EXAMPLE OFFICE, Colombia'),
      scan('2026-11-13T14:15:00Z', 'Start of customs inspection in destination country', 1, 'COEXAM'),
      scan('2026-11-13T14:10:00Z', 'Arrival at Mexico Exchange Zone, awaiting entry into customs', 1, 'COLOMBIA'),
      scan('2026-10-23T08:36:00Z', 'Piece deposited in a bag and sent to the destination country office.', 1, 'Example Office, Mexico City'),
    ] }, number, identity()).events?.map(({ description, time, time_zone }) => [description, time, time_zone]);
    expect(events).toEqual([
      ['Start of customs inspection in destination country', '2026-11-14T01:15:00.000Z', 'America/Bogota'],
      ['Arrived at sorting center in destination country', '2026-11-14T01:10:00.000Z', 'America/Bogota'],
      ['Arrival at Mexico Exchange Zone, awaiting entry into customs', '2026-11-14T01:10:00.000Z', 'America/Bogota'],
      ['Piece deposited in a bag and sent to the destination country office.', '2026-10-23T14:36:00.000Z', 'America/Mexico_City'],
    ]);
  });

  it("gives Correos de México's copies of USPS's scans at an office of exchange their six hours back, as local times", () => {
    // Correos de México shows USPS's wall clock there as UTC on Mexico City's clock, and the delivery's as it is.
    // It names the country alone, which has several clocks.
    const read = (states: unknown[]) => parseParcelsAppResponse({ carriers: ['Mexico Post', 'USPS'], originCode: 'US', destinationCode: 'MX', states },
      number, identity()).events?.map(({ time, local_time }) => time ?? `local ${String(local_time)}`);
    const at = (date: string, status: string) => ({ date, status, carrier: 0, location: 'United States of America' });
    expect(read([at('2026-11-13T03:20:00Z', 'In the international exchange area towards the destination country')])).toEqual(['local 2026-11-13T09:20:00.000']);
    expect(read([at('2026-11-13T03:20:00Z', 'International Delivery')])).not.toContain('local 2026-11-13T09:20:00.000');
  });

  it("reads USPS's scans in Asendia USA's feed on their facility's clock, and Asendia's own as UTC", () => {
    const scan = (date: string, status: string, location?: string) => ({ date, status, carrier: 0, ...(location ? { location } : {}) });
    const events = parseParcelsAppResponse({ carriers: ['Asendia United States'], originCode: 'US', destinationCode: 'FR', states: [
      scan('2026-11-13T07:20:00Z', 'Processed Through USPS Regional Facility', 'CHICAGO IL INTERNATIONAL DISTRIBUTION CENTER, IL, United States'),
      scan('2026-11-13T07:20:00Z', 'Arrived at USPS Regional Facility'),
      scan('2026-11-11T16:05:12Z', 'Dispatched by Asendia', 'EXAMPLE CITY, IL, United States'),
      scan('2026-11-11T00:00:00Z', 'Pre-Shipment, USPS Awaiting Item'),
    ] }, number, identity()).events?.map(({ description, time, local_time }) => [description, time ?? `local ${String(local_time)}`]);
    expect(events).toEqual([
      ['Processed Through USPS Regional Facility', '2026-11-13T13:20:00.000Z'],
      ['Arrived at USPS Regional Facility', 'local 2026-11-13T07:20:00.000'],
      ['Dispatched by Asendia', '2026-11-11T16:05:12.000Z'],
      ['Pre-Shipment, USPS Awaiting Item', '2026-11-11T00:00:00.000Z'],
    ]);
  });

  it("keeps Nova Post's dates as the instants its own feed states, in Ukraine and abroad", () => {
    const scan = (date: string, status: string, location: string) => ({ date, status, carrier: 0, location });
    const events = parseParcelsAppResponse({ carriers: ['Nova Post'], originCode: 'PL', destinationCode: 'UA', states: [
      scan('2026-12-19T16:36:41Z', 'Arrived at the sorting center', 'Lviv'),
      scan('2026-12-17T19:07:09Z', 'Left customs terminal', 'Warsaw'),
    ] }, number, identity()).events?.map(({ description, time }) => [description, time]);
    expect(events).toEqual([
      ['Arrived at the sorting center', '2026-12-19T16:36:41.000Z'],
      ['Left customs terminal', '2026-12-17T19:07:09.000Z'],
    ]);
  });

  it('reads EMS\'s office of exchange in a country of several clocks on the one most of its people live on', () => {
    // On a parcel to Chile, EMS's arrival and import customs at the Santiago office came at the digits of UPU's
    // copies placed there; read under ParcelsApp's label they came three hours early.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const states = (destination: string, office: string) => [
      scan('2026-11-06T01:36:00Z', 'Item presented to import Customs', 0, `${office}, ${destination}`),
      scan('2026-11-06T01:36:00+00:00', 'Presented to import customs', 1, 'Example Town'),
      scan('2026-11-06T00:59:00Z', 'Arrived at sorting center in destination', 0, `${office}, ${destination}`),
      scan('2026-11-06T00:59:00+00:00', 'Arrived at destination import office', 1, 'Example City'),
    ];
    const times = (destination: string, office: string) => parseParcelsAppResponse({ carriers: ['Universal Postal Union', 'EMS'],
      origin: 'Netherlands', destination, states: states(destination, office) }, number, identity()).events
      ?.map((event) => [event.description, event.time, event.time_zone]);
    expect(times('Chile', 'EXAMPLE EMS')).toEqual([
      ['Item presented to import Customs', '2026-11-06T04:36:00.000Z', 'America/Santiago'],
      ['Arrived at sorting center in destination', '2026-11-06T03:59:00.000Z', 'America/Santiago'],
    ]);
    // EMS's copies alone keep their place's clock.
    expect(parseParcelsAppResponse({ carriers: ['Universal Postal Union', 'EMS'], origin: 'Netherlands', destination: 'Chile',
      states: states('Chile', 'EXAMPLE EMS').filter(({ carrier }) => carrier === 1) }, number, identity()).events
      ?.map((event) => [event.description, event.time, event.time_zone])).toEqual([
      ['Presented to import customs', '2026-11-06T04:36:00.000Z', 'America/Santiago'],
      ['Arrived at destination import office', '2026-11-06T03:59:00.000Z', 'America/Santiago'],
    ]);
    // A country whose states keep their own clocks names no office's clock.
    expect(times('United States', 'EXAMPLE ISC')?.filter(([description]) => /import/.test(String(description))).map(([, , zone]) => zone))
      .not.toContain('America/New_York');
  });

  it('leaves out GEODIS Poland\'s summary, which ParcelsApp dates after each of its reads', () => {
    // GEODIS Poland's own tracker gives the status with no scan; ParcelsApp's date moves with its reads.
    const summary = { date: '2026-10-28T16:55:00Z', status: 'Transferred Data', carrier: 0 };
    expect(() => parseParcelsAppResponse({ carriers: ['Pekaes'], states: [summary] }, number, identity()))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseParcelsAppHtml(rendered(carrierRow('28 Oct 2026', '16:55', 'Transferred Data', 'Pekaes')), number))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    const parsed = parseParcelsAppResponse({ carriers: ['Pekaes'], states: [summary,
      { date: '2026-10-28T09:30:00Z', status: 'Shipment picked up', carrier: 0 }] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.time])).toEqual([['Shipment picked up', '2026-10-28T08:30:00.000Z']]);
  });

  it('reads FIRST LINE\'s scans in China on Beijing\'s clock with its own map, and its partner\'s in the destination on theirs', () => {
    // 17TRACK's copies of the Chinese rows have Beijing's instants; GOFO's own scans give California's clock.
    const scan = (date: string, status: string, carrier: number, location?: string) => ({ date, status, carrier, ...(location ? { location } : {}) });
    const parsed = parseParcelsAppResponse({ carriers: ['1ST', 'GoFo Express'], originCode: 'CN', destinationCode: 'US', states: [
      scan('2026-10-21T05:22:36Z', 'In Transit to Next Facility', 1, 'Example Grove, CA'),
      scan('2026-10-21T05:22:00Z', 'Arrived at Facility', 0, 'Example Grove, CA, Example Grove CA 00000'),
      scan('2026-10-19T11:30:00Z', 'Import Scan', 0, 'Los Angeles USA US'),
      scan('2026-10-18T05:55:00Z', 'Arrived at Destination Airport', 0, 'Los Angeles USA US'),
      scan('2026-10-18T05:43:00Z', 'Departed from Origin Airport', 0, 'SHENZHEN'),
      scan('2026-10-17T16:51:00Z', 'Arrived at Origin Airport', 0, 'SZ international airport'),
      scan('2026-10-16T16:41:00Z', 'Export customs declaration completed', 0, 'SHENZHEN'),
      scan('2026-10-16T02:34:00Z', 'Packaged', 0, 'SHENZHEN'),
      scan('2026-10-15T22:30:00Z', 'Barcode scanning', 0, 'SHENZHEN'),
      scan('2026-10-14T16:08:00Z', 'Forecast has been received', 0),
    ] }, number, identity());
    expect(parsed.events?.map((event) => [event.description, event.time, event.stage, event.stage_source])).toEqual([
      ['In Transit to Next Facility', '2026-10-21T12:22:36.000Z', 'in_transit', 'wording:language'],
      ['Arrived at Facility', '2026-10-21T12:22:00.000Z', 'in_transit', 'wording:language'],
      ['Import Scan', '2026-10-19T18:30:00.000Z', 'in_transit', 'wording:language'],
      ['Arrived at Destination Airport', '2026-10-18T12:55:00.000Z', 'in_transit', 'carrier_map'],
      ['Departed from Origin Airport', '2026-10-17T21:43:00.000Z', 'in_transit', 'wording:language'],
      ['Arrived at Origin Airport', '2026-10-17T08:51:00.000Z', 'in_transit', 'wording:language'],
      ['Export customs declaration completed', '2026-10-16T08:41:00.000Z', 'in_transit', 'carrier_map'],
      ['Packaged', '2026-10-15T18:34:00.000Z', 'in_transit', 'carrier_map'],
      ['Barcode scanning', '2026-10-15T14:30:00.000Z', 'accepted', 'carrier_map'],
      ['Forecast has been received', '2026-10-14T08:08:00.000Z', 'registered', 'carrier_map'],
    ]);
  });

  it('reads bpost\'s office of exchange abroad on its own clock, and bpost\'s copies of its scans on Brussels\'s', () => {
    // bpost's own feed copies an office's departure at the same instant, an hour later by the digits for an office in London.
    expect(parseParcelsAppResponse({ carriers: ['Bpost Belgium'], originCode: 'GB', destinationCode: 'DE', states: [
      { date: '2026-07-21T15:44:00Z', status: 'Item has passed a checkpoint', carrier: 0 },
      { date: '2026-07-21T14:44:00Z', status: 'Departure from office of exchange', carrier: 0, location: 'EXAMPLE OFFICE, United Kingdom' },
    ] }, number, identity()).events?.map((scan) => scan.time)).toEqual(['2026-07-21T13:44:00.000Z', '2026-07-21T13:44:00.000Z']);
  });

  it('reads the origin post\'s leg in UPU\'s and EMS\'s copies on the origin\'s clock, wherever their place is a code', () => {
    // China Post's scans in China share these digits; read as UTC, export customs would follow the release.
    const result = parseParcelsAppResponse({ carriers: ['Universal Postal Union', 'EMS'], originCode: 'CN', destinationCode: 'GB', states: [
      { date: '2026-10-12T09:00:00Z', status: 'Arrival at inward office of exchange', carrier: 0, location: 'EXAMPLE' },
      { date: '2026-10-11T02:42:00Z', status: 'Item returned from export Customs/Security', carrier: 0, location: 'GZSGJHHJ' },
      { date: '2026-10-10T21:58:00+00:00', status: 'Presented to export customs and security', carrier: 1, location: 'GZSGJHHJ' },
      { date: '2026-10-10T15:55:00Z', status: 'Posting/Collection', carrier: 0, location: '510000' },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-10-12T09:00:00.000Z', // past the origin's leg
      '2026-10-10T18:42:00.000Z', '2026-10-10T13:58:00.000Z', '2026-10-10T07:55:00.000Z',
    ]);
  });

  it("reads Australia Post's scans as its own wall clocks, in Australia on the clock of the state or capital they name", () => {
    // Live shape: Australia Post's own instants are these digits at +10:00 in Queensland and +11:00 in New South Wales.
    const result = parseParcelsAppResponse({ carriers: ['Australia Post', 'Universal Postal Union'], originCode: 'AU', destinationCode: 'GB', states: [
      { date: '2026-11-13T13:00:00Z', status: 'Arrived at facility', carrier: 0, location: 'EXAMPLE, United Kingdom' },
      { date: '2026-11-12T14:16:18Z', status: 'Lodged by Sender', carrier: 0, location: 'EXAMPLE TOWN QLD' },
      { date: '2026-11-12T09:25:00Z', status: 'Item has been handed over to the air carrier', carrier: 0, location: '' },
      { date: '2026-11-11T22:21:11Z', status: 'Cleared and awaiting international departure', carrier: 0, location: 'EXAMPLE, AUSTRALIA' },
      { date: '2026-11-11T21:25:09Z', status: 'Item processed at sorting facility', carrier: 0, location: 'EXAMPLE TOWN NSW' },
      { date: '2026-11-11T18:34:45Z', status: 'Item processed at sorting facility', carrier: 0, location: 'Example Parcel Facility (Brisbane)' },
      { date: '2026-11-11T16:38:53Z', status: 'Shipping information approved by Australia Post', carrier: 0, location: 'EXAMPLE TOWN WA' },
    ] }, number, identity());
    expect(result.events?.map((scan) => [scan.description, scan.time, scan.time_zone, scan.stage ?? null])).toEqual([
      // A place abroad keeps its country's clock.
      ['Arrived at facility', '2026-11-13T13:00:00.000Z', 'Europe/London', 'in_transit'],
      ['Lodged by Sender', '2026-11-12T04:16:18.000Z', 'Australia/Brisbane', 'accepted'],
      // A scan with no place, or none a state names, takes the clock of Australia Post's scan before it.
      ['Item has been handed over to the air carrier', '2026-11-11T22:25:00.000Z', 'Australia/Sydney', 'in_transit'],
      ['Cleared and awaiting international departure', '2026-11-11T11:21:11.000Z', 'Australia/Sydney', 'in_transit'],
      // New South Wales keeps summer time in November, Queensland none.
      ['Item processed at sorting facility', '2026-11-11T10:25:09.000Z', 'Australia/Sydney', 'in_transit'],
      // "WA" is Western Australia here, not Washington.
      ['Shipping information approved by Australia Post', '2026-11-11T08:38:53.000Z', 'Australia/Perth', 'registered'],
      ['Item processed at sorting facility', '2026-11-11T08:34:45.000Z', 'Australia/Brisbane', 'in_transit'],
    ]);
  });

  it("reads Australia Post's scans at a state written in title case on that state's clock", () => {
    // ParcelsApp writes some of the places it relays in title case: "Example Town, Qld" is Queensland's, as its capitals are.
    const result = parseParcelsAppResponse({ carriers: ['Cainiao', 'Australia Post'], originCode: 'CN', destinationCode: 'AU', states: [
      { date: '2026-12-01T09:15:00Z', status: 'WITH AUSTRALIA POST FOR DELIVERY TODAY', carrier: 1, location: 'Example Town, Qld' },
      { date: '2026-11-30T09:15:00Z', status: 'Item processed at facility', carrier: 1, location: 'Example Town, Vic' },
    ] }, number, identity());
    expect(result.events?.map((scan) => [scan.time, scan.time_zone, scan.stage ?? null])).toEqual([
      ['2026-11-30T23:15:00.000Z', 'Australia/Brisbane', 'out_for_delivery'],
      // Victoria keeps summer time in December.
      ['2026-11-29T22:15:00.000Z', 'Australia/Melbourne', 'in_transit'],
    ]);
  });

  it('reads the Australian scans of the postal feeds on the clock of the state or state capital they name', () => {
    // Australia Post dates the same scans in Sydney at +11:00 in October; Brisbane keeps +10:00.
    const result = parseParcelsAppResponse({ carriers: ['Universal Postal Union', 'EMS'], originCode: 'AU', destinationCode: 'SA', states: [
      { date: '2026-10-08T05:46:00Z', status: 'Departed country of origin', carrier: 0, location: 'SYDNEY EMS, Australia' },
      { date: '2026-10-07T23:47:00+00:00', status: 'Arrived at export office', carrier: 1, location: 'Sydney' },
      { date: '2026-10-07T20:15:00+00:00', status: 'Item presented to export customs/security', carrier: 1, location: 'EXAMPLE TOWN WA 6000' },
    ] }, number, identity());
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-10-07T18:46:00.000Z', '2026-10-07T12:47:00.000Z', '2026-10-07T12:15:00.000Z',
    ]);
    // A state's abbreviation places no scan outside Australia: "SA" is not South Australia here.
    expect(parseParcelsAppResponse({ carriers: ['Universal Postal Union'], originCode: 'CN', destinationCode: 'GB', states: [
      { date: '2026-10-06T16:28:00Z', status: 'Arrival at inward office of exchange', carrier: 0, location: 'EXAMPLE SA' },
    ] }, number, identity()).events?.[0]?.time).toBe('2026-10-06T16:28:00.000Z');
  });

  it("reads the postal feeds' scans in a country of several clocks that their place names alone on its main clock", () => {
    // Correos Chile's own posting and Correios Brazil's arrival have these digits at -03:00.
    const times = (states: Record<string, unknown>[], carriers = ['Universal Postal Union', 'EMS']) => parseParcelsAppResponse(
      { carriers, originCode: 'CL', destinationCode: 'BR', states }, number, identity()).events?.map(({ time }) => time);
    expect(times([
      { date: '2026-09-29T08:06:00Z', status: 'Item presented to import Customs', carrier: 0, location: 'EXAMPLE CITY, Brazil' },
      { date: '2026-09-29T08:05:00+00:00', status: 'Arrived at inward office of exchange', carrier: 1, location: 'EXAMPLE CITY, Brazil' },
      { date: '2026-09-14T17:28:00Z', status: 'Departed country of origin', carrier: 0, location: 'SANTIAGO EXAMPLE, Chile' },
      { date: '2026-09-14T08:18:00Z', status: 'Arrived at international sorting center in country of origin', carrier: 0, location: 'SANTIAGO EXAMPLE, Chile' },
      { date: '2026-09-11T10:43:00Z', status: 'Posting/Collection', carrier: 0, location: 'SANTIAGO EXAMPLE, Chile' },
    ])).toEqual([
      '2026-09-29T11:06:00.000Z', '2026-09-29T11:05:00.000Z', '2026-09-14T20:28:00.000Z', '2026-09-14T11:18:00.000Z', '2026-09-11T13:43:00.000Z',
    ]);
    // A state's code is no country: "MN" is not Mongolia here.
    expect(times([{ date: '2026-09-29T08:06:00Z', status: 'Arrival at inward office of exchange', carrier: 0, location: 'EXAMPLE CITY, MN' }]))
      .toEqual(['2026-09-29T08:06:00.000Z']);
  });

  it("reads China Post's copies of the origin post's scans abroad on the origin's clock, not on China Post's", () => {
    // Live shape: an item posted in Indonesia for China. Pos Indonesia's acceptance and UPU's copies of the posting and
    // export scans have these digits on Jakarta's clock; read on Beijing's, China Post's copies came an hour before them.
    const clocks = parseParcelsAppResponse({ carriers: ['Pos Indonesia', 'China Post'], originCode: 'ID', destinationCode: 'CN', states: [
      { date: '2026-12-09T10:28:00Z', status: 'Final delivery', carrier: 1, location: 'EXAMPLE EMS, China' },
      { date: '2026-12-01T22:43:00Z', status: 'Departed country of origin', carrier: 1, location: 'EXAMPLE, Indonesia' },
      { date: '2026-12-01T14:08:00Z', status: 'Arrived at international sorting center in country of origin', carrier: 1, location: 'EXAMPLE, Indonesia' },
      { date: '2026-11-30T12:48:00Z', status: 'Posting/Collection', carrier: 1, location: '10000A1' },
      { date: '2026-11-30T12:48:29Z', status: 'Accepted', carrier: 0 },
    ] }, number, identity()).events?.map(({ description, time, time_zone }) => [description, time, time_zone]);
    expect(clocks).toEqual([
      ['Final delivery', '2026-12-09T02:28:00.000Z', 'Asia/Shanghai'],
      ['Departed country of origin', '2026-12-01T15:43:00.000Z', 'Asia/Jakarta'],
      ['Arrived at international sorting center in country of origin', '2026-12-01T07:08:00.000Z', 'Asia/Jakarta'],
      ['Accepted', '2026-11-30T05:48:29.000Z', 'Asia/Jakarta'],
      ['Posting/Collection', '2026-11-30T05:48:00.000Z', 'Asia/Jakarta'],
    ]);
  });

  it("reads a postal feed's origin scan that nothing places on the clock of its copy, else of the origin post's scans at its minute", () => {
    // Live shape: an item posted in Russia, which has several clocks, for Armenia. UPU's posting has the minute of
    // Russian Post's own acceptance on Moscow's clock and of Armenia Post's copy of it; read as labeled, it came three hours late.
    const clocks = (states: Record<string, unknown>[], codes: Record<string, string> = { originCode: 'RU', destinationCode: 'AM' }) => parseParcelsAppResponse(
      { carriers: ['Universal Postal Union', 'Russian Post', 'Armenia Post'], ...codes, states }, number, identity()).events
      ?.map(({ description, time, time_zone, time_zone_basis }) => [description, time, time_zone, time_zone_basis]);
    const posting = { date: '2026-11-14T16:18:00Z', status: 'Posting/Collection', carrier: 0, location: '100000' };
    const copy = { date: '2026-11-14T16:18:00Z', status: 'Receive item from customer (Otb)', carrier: 2, location: 'EXAMPLE' };
    expect(clocks([{ date: '2026-11-14T16:18:24Z', status: 'Receiving: Simplified pre-filled', carrier: 1, location: 'EXAMPLE POST OFFICE' }, posting, copy])
      ?.find(([description]) => description === 'Posting/Collection')).toEqual(['Posting/Collection', '2026-11-14T13:18:00.000Z', 'Europe/Moscow', 'neighbour']);
    // A scan at its minute outside the origin places nothing: it keeps the label.
    expect(clocks([posting, copy])?.find(([description]) => description === 'Posting/Collection'))
      .toEqual(['Posting/Collection', '2026-11-14T16:18:00.000Z', 'UTC', 'label']);
    // A copy in the same words gives its clock, wherever the reply says the item came from, and the two stay one scan.
    expect(clocks([
      { date: '2026-11-11T22:03:00Z', status: 'Item returned from export Customs/Security', carrier: 0, location: 'EXAMPLE, United Arab Emirates' },
      { date: '2026-11-11T22:03:00Z', status: 'Item returned from export Customs/Security', carrier: 0, location: 'EXAMPLE EXCHANGE OFFICE' },
    ], { destinationCode: 'DZ' })?.map(([, time, zone]) => [time, zone])).toEqual([['2026-11-11T18:03:00.000Z', 'Asia/Dubai']]);
  });

  it("reads a relaying post's copy of a scan in the origin country on the origin post's clock at its minute, else on its wall clock", () => {
    // Live shape: Armenia Post (HayPost) names the Russian office by its postcode and IPS's name of Russia. Its copy of
    // Russian Post's acceptance has its minute; read on Yerevan's clock it came an hour before it.
    const clocks = (states: Record<string, unknown>[]) => parseParcelsAppResponse(
      { carriers: ['Universal Postal Union', 'Russian Post', 'Armenia Post'], originCode: 'RU', destinationCode: 'AM', states }, number, identity()).events
      ?.map(({ description, time, local_time, time_zone, time_zone_basis }) => [description, time ?? local_time, time_zone, time_zone_basis]);
    const accepted = { date: '2026-11-14T16:18:24Z', status: 'Receiving: Simplified pre-filled', carrier: 1, location: 'EXAMPLE POST OFFICE' };
    for (const location of ['100000 Russian Federation', '100000 Russian Federation (the)']) {
      const copy = { date: '2026-11-14T16:18:00Z', status: 'Receive item from customer (Otb)', carrier: 2, location };
      expect(clocks([accepted, copy])?.find(([description]) => description === 'Receive item from customer (Otb)'))
        .toEqual(['Receive item from customer (Otb)', '2026-11-14T13:18:00.000Z', 'Europe/Moscow', 'neighbour']);
      // With no scan of the origin's at its minute, it keeps its wall clock: Russia keeps several.
      expect(clocks([copy])).toEqual([['Receive item from customer (Otb)', '2026-11-14T16:18:00.000', undefined, undefined]]);
    }
    // Its own scans at home stay on Yerevan's clock.
    expect(clocks([{ date: '2026-11-16T10:00:00Z', status: 'Receive item at office of exchange (Inb)', carrier: 2, location: '375010 Armenia' }]))
      .toEqual([['Receive item at office of exchange (Inb)', '2026-11-16T06:00:00.000Z', 'Asia/Yerevan', 'carrier']]);
    // So does its despatch from the sending post's data, at the Russian office: read on Moscow's clock it came an hour
    // after HayPost listed it.
    expect(clocks([{ date: '2026-11-16T17:10:00Z', status: 'Send item abroad (EDI-received)', carrier: 2, location: '100000 Russian Federation (the)' }]))
      .toEqual([['Send item abroad (EDI-received)', '2026-11-16T13:10:00.000Z', 'Asia/Yerevan', 'carrier']]);
  });

  it("reads MaltaPost's copy of a sending post's scan on the clock of the country its office names", () => {
    // Live shape: MaltaPost names Royal Mail's office by its name and GB. Read on Malta's clock, the export came an hour
    // before MaltaPost's own row of it.
    const clocks = (states: Record<string, unknown>[]) => parseParcelsAppResponse(
      { carriers: ['Landmark Global', 'MaltaPost'], originCode: 'GB', destinationCode: 'MT', states }, number, identity()).events
      ?.map(({ description, time, local_time, time_zone, time_zone_basis }) => [description, time ?? local_time, time_zone, time_zone_basis]);
    expect(clocks([{ date: '2026-11-26T19:38:00Z', status: 'Item created', carrier: 1, location: 'EXAMPLE OFFICE (GB)' }]))
      .toEqual([['Item created', '2026-11-26T19:38:00.000Z', 'Europe/London', 'carrier']]);
    // Its own scans at home stay on Malta's clock.
    expect(clocks([{ date: '2026-12-09T15:14:35Z', status: 'Item arrived at inbound mail sorting centre', carrier: 1, location: 'EXAMPLE CENTRE (MT)' }]))
      .toEqual([['Item arrived at inbound mail sorting centre', '2026-12-09T14:14:35.000Z', 'Europe/Malta', 'carrier']]);
  });

  it("reads the US post's copies of Russian Post's scans on their office's clock and Russian Post's export copy as UTC", () => {
    // Live shape: ParcelsApp files the US post's copies of scans in Russia under Russian Post, the country after USPS's
    // words. Read on Moscow's clock, the acceptance in a town on UTC+5 came two hours after Russian Post's own row of it
    // (it keeps its wall clock), and Russian Post's export copy, rounded to the minute on UTC's wall clock, three hours
    // before its own row.
    const clocks = (states: Record<string, unknown>[]) => parseParcelsAppResponse(
      { carriers: ['Russian Post'], originCode: 'RU', destinationCode: 'US', states }, number, identity()).events
      ?.map(({ description, time, local_time, time_zone, time_zone_basis, stage }) => [description, time ?? local_time, time_zone, time_zone_basis, stage]);
    const acceptance = (location: string) => ({ date: '2026-11-10T20:47:00Z', status: 'Acceptance, RUSSIAN FEDERATION', carrier: 0, location });
    expect(clocks([
      { date: '2026-11-12T07:01:15Z', status: 'International processing: Transferred to carrier', carrier: 0 },
      { date: '2026-11-12T04:01:00Z', status: 'International processing: Transferred to carrier', carrier: 0 },
      { date: '2026-11-11T22:30:00Z', status: 'Processed Through Facility, MOSKVA EXAMPLE, RUSSIAN FEDERATION', carrier: 0, location: 'MOSKVA EXAMPLE' },
      { date: '2026-11-11T05:10:20Z', status: 'Processing: Left sorting center', carrier: 0, location: 'Moscow Example Sorting Center' },
      { date: '2026-11-11T01:10:20Z', status: 'Processing: Arrived at sorting center', carrier: 0, location: 'Moscow Example Sorting Center' },
      acceptance('YEKATERINBURG'),
    ])).toEqual([
      ['International processing: Transferred to carrier', '2026-11-12T04:01:15.000Z', 'Europe/Moscow', 'carrier', 'in_transit'],
      ['International processing: Transferred to carrier', '2026-11-12T04:01:00.000Z', undefined, undefined, 'in_transit'],
      ['Processed Through Facility, MOSKVA EXAMPLE, RUSSIAN FEDERATION', '2026-11-11T19:30:00.000Z', 'Europe/Moscow', 'place', 'in_transit'],
      ['Processing: Left sorting center', '2026-11-11T02:10:20.000Z', 'Europe/Moscow', 'carrier', 'in_transit'],
      ['Processing: Arrived at sorting center', '2026-11-10T22:10:20.000Z', 'Europe/Moscow', 'carrier', 'in_transit'],
      ['Acceptance, RUSSIAN FEDERATION', '2026-11-10T20:47:00.000', undefined, undefined, 'accepted'],
    ]);
    // Outside Moscow's and Kaliningrad's zones, or at a place the gazetteer does not find, the copy keeps its wall clock,
    // or takes that of Russian Post's own row at its minute: the gazetteer puts Kazan, on Moscow time, on Ulyanovsk's clock.
    expect(clocks([acceptance('KAZAN')])).toEqual([['Acceptance, RUSSIAN FEDERATION', '2026-11-10T20:47:00.000', undefined, undefined, 'accepted']]);
    expect(clocks([acceptance('KALININGRAD')])).toEqual([['Acceptance, RUSSIAN FEDERATION', '2026-11-10T18:47:00.000Z', 'Europe/Kaliningrad', 'place', 'accepted']]);
    expect(clocks([acceptance('EXAMPLE TOWN')])).toEqual([['Acceptance, RUSSIAN FEDERATION', '2026-11-10T20:47:00.000', undefined, undefined, 'accepted']]);
    expect(clocks([{ date: '2026-11-10T20:47:24Z', status: 'Receiving: Simplified pre-filled', carrier: 0, location: 'EXAMPLE POST OFFICE' }, acceptance('EXAMPLE TOWN')])
      ?.find(([description]) => description === 'Acceptance, RUSSIAN FEDERATION'))
      .toEqual(['Acceptance, RUSSIAN FEDERATION', '2026-11-10T17:47:00.000Z', 'Europe/Moscow', 'neighbour', 'accepted']);
    // Russian Post's own row of the export, to the second, stays on Moscow's clock.
    expect(clocks([{ date: '2026-11-12T07:01:15Z', status: 'International processing: Transferred to carrier', carrier: 0 }]))
      .toEqual([['International processing: Transferred to carrier', '2026-11-12T04:01:15.000Z', 'Europe/Moscow', 'carrier', 'in_transit']]);
    // Live shape: an export row rounded to the minute with no row of the export beside it is the export's own, as Russian
    // Post's "Released from Russia" stated it at that minute with its offset. Read as UTC, it came three hours late.
    expect(clocks([
      { date: '2026-11-05T18:47:00Z', status: 'International processing: Transferred to carrier', carrier: 0 },
      { date: '2026-11-04T23:12:55Z', status: 'Prepared for shipment from Russia', carrier: 0, location: 'Example Town, 100000' },
    ])?.[0]).toEqual(['International processing: Transferred to carrier', '2026-11-05T15:47:00.000Z', 'Europe/Moscow', 'carrier', 'in_transit']);
  });

  it("reads Russian Post's copies of a sending post's scans abroad on that country's clock", () => {
    // Live shape: a PostNL parcel for Russia. Russian Post's copies name the Netherlands alone; read on Moscow's clock the
    // acceptance came two hours before PostNL's own receipt, which Postal Ninja's copy of it follows by a minute.
    const clocks = (states: Record<string, unknown>[]) => parseParcelsAppResponse(
      { carriers: ['PostNL - Netherlands Post', 'Russian Post'], originCode: 'NL', destinationCode: 'RU', states }, number, identity()).events
      ?.map(({ description, time, local_time, time_zone }) => [description, time ?? local_time, time_zone]);
    expect(clocks([
      { date: '2026-11-23T08:01:00Z', status: 'Shipped from the Netherlands', carrier: 1, location: 'Netherlands' },
      { date: '2026-11-19T22:29:00Z', status: 'Arrived at the Post office', carrier: 1, location: 'Netherlands' },
    ])).toEqual([
      ['Shipped from the Netherlands', '2026-11-23T07:01:00.000Z', 'Europe/Amsterdam'],
      ['Arrived at the Post office', '2026-11-19T21:29:00.000Z', 'Europe/Amsterdam'],
    ]);
    // Its own rows in Russia keep Moscow's clock.
    expect(clocks([{ date: '2026-11-26T10:00:00Z', status: 'Arrived at the Post office', carrier: 1, location: 'Russia' }]))
      .toEqual([['Arrived at the Post office', '2026-11-26T07:00:00.000Z', 'Europe/Moscow']]);
    // Live shape: its rows at the Dutch exchange office, named by country and office code, are instants under the UTC
    // label, the minutes Russian Post's own feed states for the acceptance and export at +01:00.
    expect(clocks([
      { date: '2026-11-26T10:00:00Z', status: 'Arrived at the Post office', carrier: 1, location: 'Russia RUMOWA (RUMOWA)' },
      { date: '2026-11-21T14:02:00Z', status: 'Export of international mail', carrier: 1, location: 'Netherlands NLHAGA (NLHAGA)' },
      { date: '2026-11-19T21:29:00Z', status: 'Acceptance', carrier: 1, location: 'Netherlands NLHAGA (NLHAGA)' },
    ])).toEqual([
      ['Arrived at the Post office', '2026-11-26T07:00:00.000Z', 'Europe/Moscow'],
      ['Export of international mail', '2026-11-21T14:02:00.000Z', undefined],
      ['Acceptance', '2026-11-19T21:29:00.000Z', undefined],
    ]);
  });

  it("reads Cainiao's Russian copies of Russian Post's scans at an office in Moscow's or Kaliningrad's zone on that clock", () => {
    // Live shape: on an item from China, ParcelsApp files Russian Post's scans in Russian under Cainiao, naming the office
    // by its postcode. Under the UTC label, the customs scan came three hours after Russian Post's own row of it.
    const clocks = (location: string) => parseParcelsAppResponse(
      { carriers: ['China Post', 'Cainiao'], originCode: 'CN', destinationCode: 'RU',
        states: [{ date: '2026-11-11T11:22:00Z', status: 'Таможенное оформление', carrier: 1, location }] }, number, identity()).events
      ?.map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]);
    expect(clocks('Ru, 140000')).toEqual([['2026-11-11T08:22:00.000Z', 'Europe/Moscow', 'carrier']]);
    expect(clocks('Ru, 236000')).toEqual([['2026-11-11T09:22:00.000Z', 'Europe/Kaliningrad', 'carrier']]);
    // East of the Volga a region can keep another clock: the office is left to the other steps, here the label.
    expect(clocks('Ru, 630000')).toEqual([['2026-11-11T11:22:00.000Z', 'UTC', 'label']]);
  });

  it("reads Emirates Post's scans on Dubai's clock, placed where they name a UAE city", () => {
    // Live shape: "Emirates Post Group" gives Emirates Post's own scans at its tracker's digits, which it dates on Dubai's
    // clock where it names a UAE city; read as labeled they came four hours late, after the UPU's copies of them.
    const clocks = (states: Record<string, unknown>[]) => parseParcelsAppResponse(
      { carriers: ['Universal Postal Union', 'Emirates Post Group'], originCode: 'AE', destinationCode: 'DZ', states }, number, identity()).events
      ?.map(({ description, time, time_zone, time_zone_basis }) => [description, time, time_zone, time_zone_basis]);
    expect(clocks([
      { date: '2026-11-11T22:03:23Z', status: 'Item returned from export Customs/Security', carrier: 1, location: 'DUBAI EXAMPLE CENTRE' },
      { date: '2026-11-11T19:49:43Z', status: 'Received - shipment under processing', carrier: 1 },
      { date: '2026-11-11T19:09:43Z', status: 'Received at counter', carrier: 1, location: 'ABU DHABI EXAMPLE' },
    ])).toEqual([
      ['Item returned from export Customs/Security', '2026-11-11T18:03:23.000Z', 'Asia/Dubai', 'place'],
      ['Received - shipment under processing', '2026-11-11T15:49:43.000Z', 'Asia/Dubai', 'carrier'],
      ['Received at counter', '2026-11-11T15:09:43.000Z', 'Asia/Dubai', 'place'],
    ]);
    // A scan in another country is not on Dubai's clock.
    expect(clocks([{ date: '2026-11-13T09:00:00Z', status: 'Arrived at destination', carrier: 1, location: 'Algeria' }]))
      .toEqual([['Arrived at destination', '2026-11-13T08:00:00.000Z', 'Africa/Algiers', 'place']]);
  });

  it('reads an Australian posting its office\'s capital names on its feed\'s clock first', () => {
    // Live shape: UPU names the office "BRISBANE" and EMS gives its code for the posting
    // Australia Post received in New South Wales at +11:00, Sydney's summer clock.
    const posting = (states: Record<string, unknown>[], carriers = ['Universal Postal Union', 'EMS']) =>
      parseParcelsAppResponse({ carriers, originCode: 'AU', destinationCode: 'SA', states }, number, identity()).events
        ?.map(({ time, description }) => [time, description]);
    const exported = [
      { date: '2026-10-08T05:46:00Z', status: 'Departed country of origin', carrier: 0, location: 'SYDNEY EMS, Australia' },
      { date: '2026-10-07T23:47:00+00:00', status: 'Arrived at export office', carrier: 1, location: 'Sydney' },
    ];
    expect(posting([...exported,
      { date: '2026-10-06T16:28:00Z', status: 'Posting/Collection', carrier: 0, location: 'BRISBANE, Australia' },
      { date: '2026-10-06T16:28:00+00:00', status: 'Posted', carrier: 1, location: 'EXAMPLE1' },
    ])?.slice(2)).toEqual([['2026-10-06T05:28:00.000Z', 'Posting/Collection'], ['2026-10-06T05:28:00.000Z', 'Posted']]);
    // With no placed scan of its feed to borrow from, the capital's clock dates it.
    expect(posting([{ date: '2026-10-06T16:28:00Z', status: 'Posting/Collection', carrier: 0, location: 'BRISBANE, Australia' }]))
      .toEqual([['2026-10-06T06:28:00.000Z', 'Posting/Collection']]);
    // A posting whose place names its state is read there; other scans keep their capital's clock.
    expect(posting([...exported,
      { date: '2026-10-07T10:00:00Z', status: 'Item presented to export customs/security', carrier: 0, location: 'BRISBANE, Australia' },
      { date: '2026-10-06T16:28:00Z', status: 'Posting/Collection', carrier: 0, location: 'EXAMPLE TOWN QLD 4000, Australia' },
    ])?.slice(2)).toEqual([
      ['2026-10-07T00:00:00.000Z', 'Item presented to export customs/security'], ['2026-10-06T06:28:00.000Z', 'Posting/Collection'],
    ]);
  });

  it('reads Saudi Post\'s scans abroad at their place or their copy\'s, and at home on Riyadh\'s clock', () => {
    // Live shape: SPL's copy of the departure from Sydney, in its own words at its
    // office, has the digits of EMS's and UPU's there; SPL's tracker gives them too.
    const times = (states: Record<string, unknown>[], timezone: string | null = null) => parseParcelsAppResponse({
      carriers: ['Universal Postal Union', 'SPL', 'EMS'], originCode: 'AU', destinationCode: 'SA', states,
    }, number, identity(), timezone).events?.map(({ time, description }) => [time, description]);
    const spl = (location: string) => ({ date: '2026-07-08T05:12:00Z', status: 'Your Shipment Is On Its Way To Destination', carrier: 1, location });
    const departed = [
      { date: '2026-07-08T05:12:00Z', status: 'Departed country of origin', carrier: 0, location: 'SYDNEY EMS, Australia' },
      { date: '2026-07-08T05:12:00+00:00', status: 'Departed from export office', carrier: 2, location: 'Sydney' },
    ];
    // Sydney keeps +10:00 in July, Riyadh +03:00.
    for (const timezone of [null, 'Asia/Riyadh']) {
      // UPU's and EMS's copies of the departure are one scan.
      expect(times([spl('SYDNEY'), ...departed], timezone)).toEqual([['2026-07-07T19:12:00.000Z', 'Your Shipment Is On Its Way To Destination'],
        ['2026-07-07T19:12:00.000Z', 'Departed country of origin']]);
    }
    // With no copy at its place, its home clock stays the guess; a location abroad rules it out.
    expect(times([spl('SYDNEY')])).toEqual([['2026-07-08T02:12:00.000Z', 'Your Shipment Is On Its Way To Destination']]);
    expect(times([spl('MELBOURNE'), ...departed])?.[0]).toEqual(['2026-07-08T02:12:00.000Z', 'Your Shipment Is On Its Way To Destination']);
    expect(times([spl('Example Town, Japan')])?.[0]?.[0]).toBe('2026-07-07T20:12:00.000Z');
    expect(times([{ ...spl('RIYADH'), date: '2026-07-14T09:10:00Z', status: 'Delivered' }])?.[0]?.[0]).toBe('2026-07-14T06:10:00.000Z');
    // Copies at its place on different clocks give none.
    expect(parseParcelsAppResponse({ carriers: ['SPL', 'Example Post', 'Other Post'], states: [
      { date: '2026-07-08T05:12:00Z', status: 'In transit', carrier: 0, location: 'Example Hub' },
      { date: '2026-07-08T05:12:00Z', status: 'Dispatched', carrier: 1, location: 'Example Hub, Switzerland' },
      { date: '2026-07-08T05:12:00Z', status: 'Dispatched', carrier: 2, location: 'Example Hub, United Kingdom' },
    ] }, number, identity()).events?.map(({ time }) => time)).toEqual([
      '2026-07-08T04:12:00.000Z', '2026-07-08T03:12:00.000Z', '2026-07-08T02:12:00.000Z',
    ]);
  });

  it('reads BRT\'s scans on Rome\'s clock and keeps the day of its untimed delivery round', () => {
    // Live shape: ParcelsApp writes the wall clocks of BRT's own page under a UTC label,
    // and its "FOR DELIVERY", which BRT dates without a time, at 00:00.
    const read = (states: Record<string, unknown>[], carriers = ['BRT Bartolini (Parcel ID)'], timezone: string | null = null) =>
      parseParcelsAppResponse({ carriers, states }, number, identity(), timezone).events
        ?.map(({ time, local_time, stage }) => ({ time, local_time, stage }));
    const scan = (date: string, status: string, location = 'EXAMPLE DEPOT (990)') => ({ date, status, carrier: 0, location });
    expect(read([
      scan('2026-10-16T15:19:00Z', 'Delivered'),
      scan('2026-10-16T07:17:00Z', 'ARRIVED AT DEPOT'),
      scan('2026-10-16T00:00:00Z', 'FOR DELIVERY'),
      scan('2026-10-15T21:00:00Z', 'DEPARTED', 'EXAMPLE ORIGIN (991)'),
    ])).toEqual([
      // The round has no time, but it follows the morning's arrival at the depot.
      { time: '2026-10-16T13:19:00.000Z', local_time: undefined, stage: 'delivered' },
      { time: undefined, local_time: '2026-10-16', stage: 'out_for_delivery' },
      { time: '2026-10-16T05:17:00.000Z', local_time: undefined, stage: 'in_transit' },
      { time: '2026-10-15T19:00:00.000Z', local_time: undefined, stage: 'in_transit' },
    ]);
    // Whatever zone routing passes, and in winter on +01:00.
    expect(read([scan('2026-10-15T21:00:00Z', 'DEPARTED')], ['BRT Bartolini'], 'UTC')?.[0]?.time).toBe('2026-10-15T19:00:00.000Z');
    expect(read([scan('2026-01-13T21:00:00Z', 'DEPARTED')], ['BRT Bartolini (DPD)'])?.[0]?.time).toBe('2026-01-13T20:00:00.000Z');
    // A location in another country takes that country's clock, and another step at 00:00 keeps its instant.
    expect(read([scan('2026-10-15T21:00:00Z', 'DEPARTED', 'Example Town, United Kingdom')])?.[0]?.time).toBe('2026-10-15T20:00:00.000Z');
    expect(read([scan('2026-10-16T00:00:00Z', 'DEPARTED')])?.[0]).toMatchObject({ time: '2026-10-15T22:00:00.000Z', local_time: undefined });
    // A date sent with no time at all keeps its day, whatever the step, instead of failing the reply.
    for (const carriers of [['BRT Bartolini (Parcel ID)'], ['Example Network']]) {
      expect(read([scan('2026-10-16', 'ARRIVED AT DEPOT'), scan('2026-10-15T21:00:00Z', 'DEPARTED')], carriers, 'Europe/Rome')).toEqual([
        { time: undefined, local_time: '2026-10-16', stage: 'in_transit' },
        { time: '2026-10-15T19:00:00.000Z', local_time: undefined, stage: 'in_transit' },
      ]);
    }
    // The rendered page gives the same day.
    const page = parseParcelsAppHtml(rendered(carrierRow('16 Oct 2026', '00:00', 'FOR DELIVERY', 'BRT Bartolini (Parcel ID)')), number);
    expect(page.events?.[0]).toMatchObject({ local_time: '2026-10-16' });
    expect(page.events?.[0]?.time).toBeUndefined();
  });

  it('keeps the day of DPD\'s driver pickup, which ParcelsApp gives at 00:00', () => {
    // Live shape: on DPD Netherlands parcels the pickup comes at 00:00 with no place, and DPD's
    // hand-over at its minute.
    const read = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['DPD'], states }, number, identity(), 'Europe/Amsterdam')
      .events?.map(({ time, local_time, stage }) => ({ time, local_time, stage }));
    expect(read([
      { date: '2026-11-02T06:26:00Z', status: 'Parcel handed to DPD', carrier: 0 },
      { date: '2026-10-30T00:00:00Z', status: 'Parcel picked up by DPD driver', carrier: 0 },
    ])).toEqual([
      { time: '2026-11-02T05:26:00.000Z', local_time: undefined, stage: 'accepted' },
      { time: undefined, local_time: '2026-10-30', stage: 'accepted' },
    ]);
    // At another time it keeps its instant.
    expect(read([{ date: '2026-10-30T09:15:00Z', status: 'Parcel picked up by DPD driver', carrier: 0 }])?.[0])
      .toEqual({ time: '2026-10-30T08:15:00.000Z', local_time: undefined, stage: 'accepted' });
  });

  it('keeps the day of a Sending row at 00:00, as Sending\'s own adapter does', () => {
    // Live shape: Spring's hub hands the parcel to Sending, whose arrival at its branch ParcelsApp gives at 00:00.
    const read = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['Spring GDS', 'Sending'], states }, number,
      identity(), 'Europe/Madrid').events?.map(({ time, local_time, description }) => ({ time, local_time, description }));
    expect(read([
      { date: '2026-12-14T09:13:00Z', status: 'In delivery', carrier: 1, location: 'Sample Town' },
      { date: '2026-12-14T00:00:00Z', status: 'Arrival', carrier: 1, location: 'Sample Town' },
      { date: '2026-12-08T00:05:00Z', status: 'Salida en ruta nacional', carrier: 1, location: 'Sample City' },
    ])).toEqual([
      { time: '2026-12-14T08:13:00.000Z', local_time: undefined, description: 'In delivery' },
      { time: undefined, local_time: '2026-12-14', description: 'Arrival' },
      { time: '2026-12-07T23:05:00.000Z', local_time: undefined, description: 'Salida en ruta nacional' },
    ]);
    // Another network's row at 00:00 keeps its instant.
    expect(read([{ date: '2026-12-14T00:00:00Z', status: 'Arrival', carrier: 0 }])?.[0]).toMatchObject({ local_time: undefined });
  });

  it('leaves out an untimed step a timed scan shows at the same stage that day', () => {
    // Live shape: BRT hands a parcel to DPD Germany, whose round ParcelsApp has at its minute.
    const states = [
      { date: '2026-10-21T06:30:01Z', status: 'Parcel out for delivery', carrier: 1 },
      { date: '2026-10-21T00:00:00Z', status: 'FOR DELIVERY', carrier: 0, location: 'EXAMPLE DEPOT (990)' },
      { date: '2026-10-20T13:20:56Z', status: 'In transit', carrier: 1 },
    ];
    const read = (list: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['BRT Bartolini', 'DPD Germany'], states: list }, number, identity())
      .events?.map(({ description }) => description);
    expect(read(states)).toEqual(['Parcel out for delivery', 'In transit']);
    // Without that scan, or with one on another day, the step keeps its day.
    expect(read(states.slice(1))).toEqual(['FOR DELIVERY', 'In transit']);
    expect(read([{ ...states[0]!, date: '2026-10-22T06:30:01Z' }, ...states.slice(1)])).toEqual(['Parcel out for delivery', 'FOR DELIVERY', 'In transit']);
  });

  it("reads myBRT's progress bar by its days, and its hand-over to BRT as BRT's collection", () => {
    // Live shape: ParcelsApp counts the steps in the seconds, at the top of an hour; BRT's own tracker lists neither step.
    const read = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['myBRT.it'], states }, number, identity());
    const bar = read([
      { date: '2030-01-03T01:00:02Z', status: 'In viaggio', carrier: 0 },
      { date: '2030-01-02T01:00:01Z', status: 'Spedizione consegnata a BRT', carrier: 0 },
    ]);
    expect(bar).toMatchObject({ current_stage: 'in_transit', last_update: null });
    expect(bar.events?.map((event) => [event.description, event.time, event.local_time, event.stage])).toEqual([
      ['In viaggio', undefined, '2030-01-03', 'in_transit'],
      ['Spedizione consegnata a BRT', undefined, '2030-01-02', 'accepted'],
    ]);
    // A single step is the bar's too; "consegnata" there is never the delivery.
    expect(read([{ date: '2030-01-02T01:00:01Z', status: 'Spedizione consegnata a BRT', carrier: 0 }]).events?.[0])
      .toMatchObject({ local_time: '2030-01-02', stage: 'accepted' });
    // Another network's two steps at such times keep their clocks.
    expect(parseParcelsAppResponse({ carriers: ['Example Network'], states: [
      { date: '2030-01-03T01:00:02Z', status: 'In transit', carrier: 0 },
      { date: '2030-01-02T01:00:01Z', status: 'Accepted', carrier: 0 },
    ] }, number, identity()).events?.every((event) => !/^\d{4}-\d{2}-\d{2}$/.test(String(event.local_time ?? '')))).toBe(true);
  });

  it('leaves out a bare delivery a later scan moves the parcel past', () => {
    // Live shapes: a first carrier's "Delivered" on its hand-over to the next, and an
    // airline's delivery to the line carrier, days before the destination's scans.
    const read = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['Example Line', 'Example Post'], states }, number, identity());
    const handOver = read([
      { date: '2026-10-13T23:00:03Z', status: 'Out for delivery', carrier: 1 },
      { date: '2026-10-08T23:00:01Z', status: 'Delivered', carrier: 0 },
      { date: '2026-10-07T10:00:00Z', status: 'In transit', carrier: 0 },
    ]);
    expect(handOver.events?.map(({ description }) => description)).toEqual(['Out for delivery', 'In transit']);
    expect(read([
      { date: '2026-10-12T01:54:00Z', status: 'Destination customs. Received at Destination Customs', carrier: 1 },
      { date: '2026-10-10T04:45:00Z', status: 'Delivered', carrier: 0 },
    ]).events?.map(({ description }) => description)).toEqual(['Destination customs. Received at Destination Customs']);
    // A delivery stays when nothing moves the parcel later, or only within the day its clocks can differ by.
    for (const later of [[], [{ date: '2026-10-09T10:00:00Z', status: 'Out for delivery', carrier: 1 }],
      [{ date: '2026-10-12T10:00:00Z', status: 'Return to sender', carrier: 1 }]]) {
      expect(read([...later, { date: '2026-10-08T23:00:01Z', status: 'Delivered', carrier: 0 }]).events?.some(({ stage }) => stage === 'delivered')).toBe(true);
    }
  });

  it('reads a DPD Group scan on the clock its labelling network shares with the destination', () => {
    // Live shape: a line carrier's parcel from China that DPD Switzerland delivers. ParcelsApp
    // names DPD's number next, and DPD Switzerland's own tracker dates the scan "+02:00".
    const swiss = '06080000000002';
    const scan = (reply: Record<string, unknown>, trackingNumber = number, timezone: string | null = null) => parseParcelsAppResponse({
      carriers: ['Example Line', 'DPD Group'], originCode: 'CN', destinationCode: 'CH', next_tracking_ids: [swiss],
      states: [{ date: '2026-07-02T10:37:00+00:00', status: 'Parcel handed', carrier: 1 }], ...reply,
    }, trackingNumber, identity(trackingNumber), timezone).events?.[0];
    const time = (...args: Parameters<typeof scan>) => scan(...args)?.time;
    const wall = (...args: Parameters<typeof scan>) => [scan(...args)?.time, scan(...args)?.local_time];
    expect(time({})).toBe('2026-07-02T08:37:00.000Z');
    expect(time({}, number, 'Europe/London')).toBe('2026-07-02T08:37:00.000Z');
    // The number asked can be DPD's own.
    expect(time({ next_tracking_ids: undefined }, swiss)).toBe('2026-07-02T08:37:00.000Z');
    // Without a network's number, the zone is not known: routing's zone, or the wall clock, stays.
    expect(wall({ next_tracking_ids: undefined })).toEqual([undefined, '2026-07-02T10:37:00.000']);
    expect(wall({ next_tracking_ids: ['06460000000002'] })).toEqual([undefined, '2026-07-02T10:37:00.000']);
    expect(time({ next_tracking_ids: undefined }, number, 'Europe/Zurich')).toBe('2026-07-02T08:37:00.000Z');
    // Nor is it when the destination, or an origin with a DPD network, keeps another clock, or none is named.
    for (const reply of [{ destinationCode: 'GB' }, { originCode: 'GB' }, { destinationCode: 'US' }, { destinationCode: undefined }]) {
      expect(wall(reply)).toEqual([undefined, '2026-07-02T10:37:00.000']);
    }
    // An origin without a DPD network that may have labelled the parcel, or one on the same clock, leaves it:
    // DPD China numbers its parcels by its depot prefix, which the parcel's numbers do not carry.
    expect(time({ originCode: 'DE' })).toBe('2026-07-02T08:37:00.000Z');
    expect(wall({ next_tracking_ids: [swiss, '84159999999990'] })).toEqual([undefined, '2026-07-02T10:37:00.000']);
    // A scan with a location is read there.
    expect(time({ states: [{ date: '2026-07-02T10:37:00+00:00', status: 'Parcel handed', carrier: 1, location: 'Example Hub, United Kingdom' }] }))
      .toBe('2026-07-02T09:37:00.000Z');
  });

  it('names the carrier of the newest scan as the partner when its own rule claims a number ParcelsApp names next', () => {
    // Live shape: a forwarder's sea freight that DPD Poland carries on abroad, with DPD Poland's waybill next.
    const waybill = '1000000000017U';
    const read = (reply: Record<string, unknown>) => parseParcelsAppResponse({
      carriers: ['Example Line', 'DPD Poland', 'DPD Group'], originCode: 'CN', destinationCode: 'ES', next_tracking_ids: [waybill],
      states: [
        { date: '2030-01-12T06:34:09Z', status: 'Parcel out for delivery', carrier: 2 },
        { date: '2030-01-12T06:34:09Z', status: 'Release for delivery abroad', carrier: 1 },
        { date: '2030-01-08T09:06:29Z', status: 'Receipt of the package at the DPD branch', carrier: 1 },
        { date: '2030-01-02T02:15:35Z', status: 'Goods received', carrier: 0 },
      ], ...reply,
    }, number, identity());
    const partner = (reply: Record<string, unknown>) => {
      const { delivery_carrier, delivery_tracking_number } = read(reply);
      return [delivery_carrier, delivery_tracking_number];
    };
    expect(partner({})).toEqual(['dpd-pl', waybill]);
    // The number asked, a number no rule of the newest scan's carrier claims, or none, names no partner.
    for (const next of [[number], ['1Z0000000000000000'], ['ZZ1'], undefined]) expect(partner({ next_tracking_ids: next })).toEqual([undefined, undefined]);
    // Nor does a partner with no scan yet, or one whose scans another carrier's follow.
    expect(partner({ states: [{ date: '2030-01-02T02:15:35Z', status: 'Goods received', carrier: 0 }] })).toEqual([undefined, undefined]);
    expect(partner({ states: [{ date: '2030-01-13T08:00:00Z', status: 'Goods received', carrier: 0 },
      { date: '2030-01-12T06:34:09Z', status: 'Release for delivery abroad', carrier: 1 }] })).toEqual([undefined, undefined]);
    // Two numbers its rules claim leave the partner unnamed.
    expect(partner({ next_tracking_ids: [waybill, '1000000000025U'] })).toEqual([undefined, undefined]);
  });

  it('names no carrier for the number when its only scans are the partner\'s under the number named next', () => {
    // Live shape: a forwarder's reference whose rows are Hermes's, which ParcelsApp follows under Hermes's own number.
    const reference = 'AKR0000000001';
    const hermes = 'H9999999999999999980';
    const read = (next?: string[]) => parseParcelsAppResponse({
      carriers: ['Asendia', 'myHermes DE', '4PX Express', 'Hermes Borderguru'], destinationCode: 'DE', next_tracking_ids: next,
      states: [
        { date: '2030-01-06T02:51:37Z', status: 'The shipment has been electronically announced to Hermes. More information will follow.', carrier: 1 },
      ],
    }, reference, identity(reference));
    expect(read([hermes])).toMatchObject({ delivery_carrier: 'hermes-de', delivery_tracking_number: hermes });
    expect(read([hermes]).discovered_carrier).toBeUndefined();
    // Without the number named next, the scans' carrier stays the hint for routing to confirm.
    expect(read().discovered_carrier).toBe('hermes-de');
  });

  it('reads a scan on its known clock before the zone routing passes for the parcel', () => {
    // Filed under Speedaf, the parcel gets Lagos from routing; Cainiao's own feed dates
    // these scans on China time and on the destination's.
    const result = parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'RE', states: [
      { date: '2026-10-14T12:19:55Z', status: 'Leaving customs', carrier: 0 },
      { date: '2026-10-08T17:45:58Z', status: 'Order received successfully', carrier: 0 },
    ] }, number, identity(), 'Africa/Lagos');
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-10-14T08:19:55.000Z', '2026-10-08T09:45:58.000Z']);
  });

  it('reads a scan at a place that states its offset, as Morning Global writes them, at that offset', () => {
    // Morning Global's own row of the arrival is 03:09 at UTC+2; read on Hong Kong's clock, the copy came six hours early.
    const read = (states: Record<string, unknown>[]) => parseParcelsAppResponse({ carriers: ['Morning Global'], destinationCode: 'IL', states },
      number, identity(), 'Asia/Hong_Kong').events?.map((scan) => [scan.description, scan.time, scan.location, scan.time_zone]);
    expect(read([{ date: '2030-11-28T03:09:00Z', status: 'Arrive Destination', carrier: 0, location: 'IL (UTC+2)' }]))
      .toEqual([['Arrive Destination', '2030-11-28T01:09:00.000Z', 'IL', undefined]]);
    // An offset Britain's clock did not have then is not read; the scan keeps its carrier's clock, as before.
    expect(read([{ date: '2030-07-08T06:40:00Z', status: 'Arrive Destination', carrier: 0, location: 'GB (UTC+0)' }])?.[0]?.[1])
      .toBe('2030-07-07T22:40:00.000Z');
    expect(read([{ date: '2030-07-08T06:40:00Z', status: 'Arrive Destination', carrier: 0, location: 'GB (UTC+1)' }])?.[0]?.[1])
      .toBe('2030-07-08T05:40:00.000Z');
  });

  it('reads GOFO Canada\'s label on Toronto time and GOFO\'s US labels on Pacific time', () => {
    // GOFO CA's own reply dates the label -04:00, seconds after the origin scan that YunExpress
    // relays on China time; read on Pacific, the label came three hours after it.
    const label = (destinationCode: string) => parseParcelsAppResponse({ carriers: ['Yun Express', 'GoFo Express'], destinationCode, states: [
      { date: '2030-07-02T07:34:08Z', status: 'Shipping Label Created', carrier: 1 },
      { date: '2030-07-02T19:34:05Z', status: 'Arrived at origin facility', carrier: 0, location: 'Example City, China' },
    ] }, number, identity()).events?.map((scan) => [scan.description, scan.time]);
    expect(label('CA')).toEqual([
      ['Shipping Label Created', '2030-07-02T11:34:08.000Z'],
      ['Arrived at origin facility', '2030-07-02T11:34:05.000Z'],
    ]);
    expect(label('US')?.[0]).toEqual(['Shipping Label Created', '2030-07-02T14:34:08.000Z']);
  });

  it('holds back a scan with no place that only a guess dates, until a read catches up with it', () => {
    // On EcoScooting's catalog clock, UTC, a step on China's wall clock comes out hours after the read.
    const payload = { carriers: ['Example Forwarder', 'DPD'], states: [
      { date: '2030-01-02T13:24:16Z', status: 'Order closed' },
      { date: '2030-01-02T13:10:00Z', status: 'Order closed', carrier: 0 },
      { date: '2030-01-02T09:00:00Z', status: 'Delivered', carrier: 1, location: 'Example City, Germany' },
      { date: '2030-01-02T06:30:00Z', status: 'Order registered' },
      { date: '2030-01-02T03:39:08Z', status: 'Order received' },
    ] };
    const read = (at: string) => parseParcelsAppResponse(payload, number, identity(), 'UTC', Date.parse(at)).events?.map((scan) => [scan.description, scan.time]);
    // Its carrier's clock or its place dates the German scan, which keeps its time; under an hour ahead is kept too.
    expect(read('2030-01-02T05:47:58Z')).toEqual([
      ['Delivered', '2030-01-02T08:00:00.000Z'],
      ['Order registered', '2030-01-02T06:30:00.000Z'],
      ['Order received', '2030-01-02T03:39:08.000Z'],
    ]);
    expect(read('2030-01-02T12:30:00Z')?.slice(0, 2)).toEqual([
      ['Order closed', '2030-01-02T13:24:16.000Z'],
      ['Order closed', '2030-01-02T13:10:00.000Z'],
    ]);
    // The rendered page holds it back too.
    const html = rendered(row('02 Jan 2030', '13:24', 'Order closed') + row('02 Jan 2030', '03:39', 'Order received'));
    expect(parseParcelsAppHtml(html, number, 'UTC', Date.parse('2030-01-02T05:47:58Z')).events?.map((scan) => scan.description)).toEqual(['Order received']);
    expect(parseParcelsAppHtml(html, number, 'UTC', Date.parse('2030-01-02T12:30:00Z')).events).toHaveLength(2);
  });

  it('reads Cainiao\'s cancellation of the order on China time, as its order', () => {
    // Filed under EcoScooting, whose catalog clock is UTC: read as labeled, the cancellation
    // came hours after the check that first returned it.
    const result = parseParcelsAppResponse({ carriers: ['Cainiao', 'CACESA Logistics'], destinationCode: 'PT', states: [
      { date: '2030-01-02T13:24:16Z', status: 'Order has been cancelled', carrier: 0 },
      { date: '2030-01-02T11:39:08Z', status: 'Order received successfully', carrier: 0 },
    ] }, number, identity(), 'UTC');
    expect(result.events?.map((scan) => [scan.description, scan.time])).toEqual([
      ['Order has been cancelled', '2030-01-02T05:24:16.000Z'],
      ['Order received successfully', '2030-01-02T03:39:08.000Z'],
    ]);
    // So does its closed pickup order, which Cainiao's own feed dates by Beijing's digits.
    const closed = parseParcelsAppResponse({ carriers: ['Cainiao'], destinationCode: 'AE', states: [
      { date: '2030-01-03T02:05:49Z', status: 'Shipment cancelled', carrier: 0 },
    ] }, number, identity(), 'UTC');
    expect(closed.events?.map((scan) => scan.time)).toEqual(['2030-01-02T18:05:49.000Z']);
  });

  it('keeps the UTC instants ParcelsApp gives Asendia USA scans wherever they happened', () => {
    // Live shape (2026-09-30): an Asendia USA return through Switzerland, filed
    // under Swiss Post. Asendia's A1 feed has the same instants, and Swiss
    // Post's own scan (its local clock shifted into "+02:00") agrees.
    const result = parseParcelsAppResponse({
      carriers: ['Swiss Post', 'Asendia United States', 'Asendia USA'],
      states: [
        { date: '2026-05-06T19:40:30+02:00', status: 'Arrival in destination country', carrier: 0, location: 'Example Centre, Switzerland, 100000' },
        { date: '2026-05-06T15:40:00Z', status: 'Arrived at destination', carrier: 1, location: 'EXAMPLE CITY, Switzerland' },
        { date: '2026-04-21T06:10:00Z', status: 'Out for delivery', carrier: 1, location: 'Germany' },
        { date: '2026-04-20T09:30:00Z', status: 'Arrived at destination', carrier: 2, location: 'EXAMPLE CITY, Germany' },
        { date: '2026-04-10T14:05:12Z', status: 'Shipment Information Received', carrier: 1 },
      ],
    }, number, identity(), 'Europe/Zurich');
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-05-06T15:40:30.000Z', // Swiss Post: 17:40:30 in Zurich
      '2026-05-06T15:40:00.000Z',
      '2026-04-21T06:10:00.000Z',
      '2026-04-20T09:30:00.000Z',
      '2026-04-10T14:05:12.000Z',
    ]);
  });

  it('keeps the instants of scans whose carrier resolved before brand and country names did', () => {
    // A Chronopost + DHL Parcel Netherlands handoff: the DHL scans carry no
    // location and were read in the parcel carrier's zone (Berlin). Their name
    // now reads them in Amsterdam, which keeps the same clock, so stored rows
    // keep their identity.
    const result = parseParcelsAppResponse({
      carriers: ['Chronopost France', 'DHL Parcel Netherlands'],
      states: [
        { date: '2026-07-03T11:42:00+00:00', status: 'Delivered', carrier: 0, location: 'EXAMPLE-VILLE' },
        { date: '2026-07-02T19:05:00+00:00', status: 'Handed over to the delivery partner', carrier: 1 },
        { date: '2026-03-29T01:30:00+00:00', status: 'Sorted at the parcel centre', carrier: 1 },
        { date: '2026-01-14T07:20:00+00:00', status: 'Received by the carrier', carrier: 1 },
      ],
    }, number, identity(), 'Europe/Berlin');
    expect(result.events?.map((scan) => scan.time)).toEqual([
      '2026-07-03T09:42:00.000Z',
      '2026-07-02T17:05:00.000Z',
      '2026-03-29T00:30:00.000Z',
      '2026-01-14T06:20:00.000Z',
    ]);
  });

  it('preserves the same unresolved brand clocks in rendered and JSON scans', () => {
    const swiss = '06080000000002';
    const page = identity(swiss).replace('</table>', `</table><ul class="events">${
      carrierRow('02 Jul 2026', '10:37', 'Delivered', 'DPD Group')}${carrierRow('14 Jan 2026', '09:15', 'Parcel handed', 'DPD Group')}</ul>`);
    const rendered = parseParcelsAppHtml(page, swiss);
    const json = parseParcelsAppResponse({ carriers: ['DPD Group'], states: [
      { date: '2026-07-02T10:37:00+00:00', status: 'Delivered', carrier: 0 },
      { date: '2026-01-14T09:15:00+00:00', status: 'Parcel handed', carrier: 0 },
    ] }, swiss, identity(swiss));
    expect(rendered.events?.map((scan) => scan.time ?? scan.local_time)).toEqual(['2026-07-02T10:37:00.000', '2026-01-14T09:15:00.000']);
    expect(rendered.events?.map((scan) => [scan.time, scan.local_time])).toEqual(json.events?.map((scan) => [scan.time, scan.local_time]));
    expect(rendered).toMatchObject({ reported_carriers: ['DPD Group'], discovered_carrier: 'dpd' });
  });

  it('parses rendered history without parsing the surrounding marketing copy', () => {
    const html = rendered(row('18 Aug 2026', '03:04', 'Electronic information submitted by shipper'));
    expect(parseParcelsAppHtml(html + '<p>Delivered 2026-09-01</p>', number, 'Europe/Zurich'))
      .toMatchObject({ current_stage: 'registered', last_update: '2026-08-18T01:04:00.000Z' });
  });

  it('skips notice rows that render a date without a time', () => {
    // Observed live on 2026-09-11 for a not-yet-scanned Colissimo label.
    const notice = row('11 Sep 2026', '', "No information about your package. We've checked all relevant couriers for «Suisse». If the country is not correct, please select the destination country below.");
    const scan = row('10 Sep 2026', '08:30', 'Electronic information submitted by shipper');
    expect(parseParcelsAppHtml(rendered(notice + scan), number, 'Europe/Zurich'))
      .toMatchObject({ current_stage: 'registered', last_update: '2026-09-10T06:30:00.000Z' });
    expect(() => parseParcelsAppHtml(rendered(notice), number)).toThrow('No usable tracking events');
    expect(() => parseParcelsAppHtml(rendered(row('today', '08:30', 'Electronic information submitted by shipper')), number)).toThrow('invalid event date');
  });
});

describe('ParcelsApp browser capture', () => {
  it('asks the browser service for the page and reads its captured API response', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(announced));
    await expect(tracker(fetcher, 'http://browser.test/v1').fetch(number)).resolves.toMatchObject({ tracking_provider: 'ParcelsApp', current_stage: 'registered' });
    const [url, options] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('http://browser.test/scrape');
    expect(JSON.parse(String(options!.body))).toMatchObject({
      url: `https://parcelsapp.com/en/tracking/${number}`, skipHttp: true, maxTier: 3,
      captureResponses: [API], settleTimeout: 15_000,
    });
  });

  it('falls back to the rendered history when no API body was captured', async () => {
    const html = rendered(row('18 Aug 2026', '03:04', 'Electronic information submitted by shipper'));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(null, { html, capturedResponses: [] }));
    await expect(tracker(fetcher).fetch(number, undefined, null, 'Europe/Zurich'))
      .resolves.toMatchObject({ current_stage: 'registered', last_update: '2026-08-18T01:04:00.000Z' });
  });

  it("reads ParcelsApp's empty view, which leaves out the number, as no history", async () => {
    const empty = '<div class="tracking-info empty"><div class="parcel"></div></div>';
    for (const error of ['NO_DATA', 'NO_TRACKER']) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured({ error, carriers: [] }, { html: empty }));
      await expect(tracker(fetcher).fetch(number)).rejects.toBeInstanceOf(NoHistoryError);
    }
    // Without the page's own answer the empty view is inconclusive, not drift.
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(null, { html: empty, capturedResponses: [] }));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'history_missing' });
    // A page that is neither the empty view nor the shipment's stays a schema failure.
    fetcher.mockResolvedValue(captured({ error: 'NO_DATA', carriers: [] }, { html: '<div class="tracking-info"></div>' }));
    await expect(tracker(fetcher).fetch(number)).rejects.toThrow('identity missing');
  });

  it("reads the page's refused lookup, a bare NO_DATA, as inconclusive rather than no history", async () => {
    const empty = '<div class="tracking-info empty"><div class="parcel"></div></div>';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured({ error: 'NO_DATA' }, { html: empty }));
    const error = await tracker(fetcher).fetch(number).catch((error: unknown) => error);
    expect(error).toMatchObject({ kind: 'indeterminate', reason: 'guest_refused' });
    expect(error).not.toBeInstanceOf(NoHistoryError);
    // A history the page renders anyway is still read.
    const html = rendered(row('18 Aug 2026', '03:04', 'Electronic information submitted by shipper'));
    fetcher.mockResolvedValue(captured({ error: 'NO_DATA' }, { html }));
    await expect(tracker(fetcher).fetch(number, undefined, null, 'Europe/Zurich')).resolves.toMatchObject({ current_stage: 'registered' });
  });

  it('tells a postcode asked for and a carrier out of reach apart from no history, as over HTTP', async () => {
    const gate = { carriers: ['SEUR'], states: [{ date: '2026-01-01T00:00:00', status: 'Enter recipient details', carrier: 0,
      require_fields: [{ name: 'zipcode', type: 'text' }] }] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(gate));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ kind: 'input_required', field: 'postcode', carrier: 'seur' });
    fetcher.mockResolvedValue(captured({ error: 'DOWN', carriers: ['Example Courier'] }));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'carrier_unavailable' });
    // A history the page renders anyway is still read.
    const html = rendered(row('18 Aug 2026', '03:04', 'Electronic information submitted by shipper'));
    fetcher.mockResolvedValue(captured(gate, { html }));
    await expect(tracker(fetcher).fetch(number, undefined, null, 'Europe/Zurich')).resolves.toMatchObject({ current_stage: 'registered' });
  });

  it('rejects a page rendered for another shipment instead of reporting its history', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(announced, { html: identity('OTHER123') }));
    await expect(tracker(fetcher).fetch(number)).rejects.toThrow('identity missing');
  });

  it('needs the browser service and never requests an arbitrary user URL', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ParcelsAppTracker({ httpClient: null }).fetch(number)).rejects.toThrow('tracking browser service');
    await expect(tracker(fetcher).fetch('http://localhost')).rejects.toThrow('Invalid tracking number');
    expect(fetcher).not.toHaveBeenCalled();
  });
});


describe('ParcelsApp direct lookup', () => {
  const reply = (data: unknown) => new Response(JSON.stringify(data));
  const prompt = { states: [{ date: '2026-01-01T00:00:00', status: 'Enter recipient details',
    require_fields: [{ name: 'zipcode', type: 'text' }] }] };

  it('retrieves history without a browser and sends the stored postcode only in the form body', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(announced));
    const result = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number, 10_000, ' 01234 ');
    expect(result).toMatchObject({ current_stage: 'registered', tracking_source: 'structured-web-response' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(API);
    expect(new URLSearchParams(String(init!.body)).get('extra[zipcode]')).toBe('01234');
    expect(JSON.stringify(result)).not.toContain('01234');
  });

  it('keeps interleaved numberless responses bound to their own requests', async () => {
    let finishFirst!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce(reply({ states: [{ date: '2026-01-02T12:00:00Z', status: 'Delivered' }] }));
    const tracker = new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) });
    const first = tracker.fetch(number);
    const second = await tracker.fetch('ZZ98765432100');
    finishFirst(reply(announced));
    expect(second.current_stage).toBe('delivered');
    expect((await first).current_stage).toBe('registered');
    expect(String(fetcher.mock.calls[0]![1]!.body)).not.toBe(String(fetcher.mock.calls[1]![1]!.body));
  });

  it('reports a postcode gate without treating it as a scan or retrying in a browser', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(prompt));
    const tracker = new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) });
    for (const postcode of [undefined, '99999']) {
      const error = await tracker.fetch(number, 10_000, postcode).catch((error: unknown) => error);
      expect(error).toMatchObject({ kind: 'input_required', field: 'postcode' });
      // The gate names no carrier.
      expect((error as InputRequiredError).carrier).toBeUndefined();
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('names the carrier a postcode gate is for, when every gate names one that maps', async () => {
    const gate = (carrier?: number) => ({ ...prompt.states[0], ...(carrier === undefined ? {} : { carrier }) });
    const gated = async (data: unknown) => new ParcelsAppTracker({ fetcher: withParcelsAppPage(vi.fn<typeof fetch>().mockResolvedValue(reply(data))) })
      .fetch(number).catch((error: unknown) => error);
    expect(await gated({ carriers: ['SEUR'], states: [gate(0)] }))
      .toMatchObject({ name: 'InputRequiredError', kind: 'input_required', field: 'postcode', carrier: 'seur' });
    expect(await gated({ carriers: ['bpost', 'bpost'], states: [gate(0), gate(1)] })).toMatchObject({ field: 'postcode', carrier: 'bpost' });
    for (const data of [
      { carriers: ['Example Courier'], states: [gate(0)] },
      { carriers: ['SEUR', 'bpost'], states: [gate(0), gate(1)] },
      { carriers: ['SEUR'], states: [gate(0), gate()] },
      { carriers: ['SEUR'], states: [gate(3)] },
    ]) {
      const error = await gated(data);
      expect(error).toMatchObject({ kind: 'input_required', field: 'postcode' });
      expect((error as InputRequiredError).carrier).toBeUndefined();
    }
  });

  it('returns the dated history of a reply with an undated state, without a browser retry', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(undatedLeg));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .resolves.toMatchObject({ tracking_source: 'structured-web-response', undated_event_count: 1 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('retains actual scans alongside a postcode gate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ states: [...prompt.states, ...announced.states] }));
    const result = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number);
    expect(result.events).toHaveLength(1);
    expect(result.current_stage).toBe('registered');
  });

  it('records challenge recovery and retains the browser identity check', async () => {
    const steps: StepRecord[] = [];
    const lookups: LookupRecord[] = [];
    const recorder: StepRecorder = { step: (record) => { steps.push(record); }, lookup: (record) => { lookups.push(record); } };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ error: 'RELOAD' })).mockResolvedValueOnce(captured(announced));
    const result = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), recorder, trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number);
    expect(result.current_stage).toBe('registered');
    expect(steps).toMatchObject([{ step: 'direct', outcome: 'challenge' }, { step: 'trawl', outcome: 'ok', fallbackFrom: 'direct' }]);
    expect(lookups).toMatchObject([{ finalStep: 'trawl', attempts: 2, outcome: 'ok' }]);

    fetcher.mockResolvedValueOnce(reply({ error: 'RELOAD' })).mockResolvedValueOnce(captured(announced, { html: identity('OTHER123') }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number)).rejects.toThrow('identity missing');

    // A ticket it did not accept sends the website for a new one, then a reload: the browser's turn too.
    fetcher.mockResolvedValueOnce(reply({ error: 'TICKET' })).mockResolvedValueOnce(captured(announced));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .resolves.toMatchObject({ current_stage: 'registered' });
  });

  it('reads a direct reply past the size cap through the browser, which accepts a larger one', async () => {
    const steps: StepRecord[] = [];
    const recorder: StepRecorder = { step: (record) => { steps.push(record); }, lookup: () => {} };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('x', { headers: { 'content-length': '3000000' } }))
      .mockResolvedValueOnce(captured(announced));
    const result = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), recorder, trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number);
    expect(result.current_stage).toBe('registered');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(steps).toMatchObject([
      { step: 'direct', outcome: 'indeterminate' },
      { step: 'trawl', outcome: 'ok', fallbackFrom: 'direct', fallbackReason: 'indeterminate' },
    ]);
  });

  it('names an error code it does not know in the schema failure', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ error: 'SOMETHING_NEW' }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number)).rejects.toThrow('ParcelsApp lookup unavailable: SOMETHING_NEW');
    fetcher.mockResolvedValue(reply({ error: '<b>no</b>' }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number)).rejects.toThrow(/^ParcelsApp lookup unavailable$/);
  });

  it('starts no browser lookup for a reply within the cap that carries no usable scan', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ states: [{ date: '2026-01-01T00:00:00Z', status: 'Tracking number not found' }] }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'No usable tracking events' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([429, 500, 503])('does not amplify HTTP %i with a browser retry', async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status, headers: { 'Retry-After': '120' } }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .rejects.toMatchObject({ status, retryAfterMs: 120_000 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(['DOWN', 'BUSY', 'PARSER', 'CAPTCHA', 'MAINTENANCE'])('leaves a failed carrier lookup (%s) inconclusive without a browser retry', async (code) => {
    const steps: StepRecord[] = [];
    const recorder: StepRecorder = { step: (record) => { steps.push(record); }, lookup: () => {} };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({
      error: code, carriers: ['Example Courier'], services: [{ name: 'Example Courier', slug: 'example-courier' }],
    }));
    const error = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), recorder, trawl: new TrawlClient('http://browser.test', fetcher) })
      .fetch(number).catch((error: unknown) => error);
    expect(error).toMatchObject({ kind: 'indeterminate', reason: 'carrier_unavailable', message: `ParcelsApp's carrier lookup failed: ${code}` });
    expect(error).not.toBeInstanceOf(NoHistoryError);
    expect(steps).toMatchObject([{ step: 'direct', outcome: 'indeterminate' }]);
    expect(steps).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([{ error: 'NO_DATA', carriers: [], services: [] }, { error: 'NO_TRACKER' }, { states: [] }])('leaves no-history replies inconclusive without browser retries: %j', async (payload) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(payload));
    const error = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number).catch((error: unknown) => error);
    expect(carrierErrorKind(error)).toBe('indeterminate');
    expect(error).toBeInstanceOf(NoHistoryError);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('reads a bare NO_DATA as a refused lookup, not a missing parcel, and spends no browser lookup on it', async () => {
    const steps: StepRecord[] = [];
    const recorder: StepRecorder = { step: (record) => { steps.push(record); }, lookup: () => {} };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ error: 'NO_DATA' }));
    const error = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), recorder, trawl: new TrawlClient('http://browser.test', fetcher) })
      .fetch(number).catch((error: unknown) => error);
    expect(error).toMatchObject({ kind: 'indeterminate', reason: 'guest_refused',
      message: "ParcelsApp refused the lookup: its API answered NO_DATA alone on the lookup's own route, asked with a ticket from the page on the lookup's own route" });
    expect(error).not.toBeInstanceOf(NoHistoryError);
    // The step's record names the route of the page whose ticket the API refused.
    expect(steps).toMatchObject([{ step: 'direct', outcome: 'indeterminate', networkRoute: 'default' }]);
    expect(fetcher).toHaveBeenCalledOnce();
    // So is the website's block of the requesting network.
    fetcher.mockResolvedValueOnce(reply({ error: 'IP_BLOCKED' }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'guest_refused', message: expect.stringContaining('answered IP_BLOCKED') });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("records the egress route of a lookup a datacenter egress read whole, and the own route of one it left to it", async () => {
    const steps: StepRecord[] = [];
    const recorder: StepRecorder = { step: (record) => { steps.push(record); }, lookup: () => {} };
    const own = vi.fn<typeof fetch>().mockImplementation(async () => reply({ error: 'NO_DATA' }));
    const egress = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({ states: [] })).mockResolvedValueOnce(reply({ error: 'IP_BLOCKED' }));
    const tracker = new ParcelsAppTracker({ fetcher: withParcelsAppPage(own), recorder, pageEgresses: [{ id: 'dc-1', fetcher: withParcelsAppPage(egress) }] });
    await expect(tracker.fetch(number)).rejects.toBeInstanceOf(NoHistoryError);
    expect(own).not.toHaveBeenCalled();
    // Refused on the egress, then on the lookup's own route: the refusal names both.
    await expect(tracker.fetch(number)).rejects.toMatchObject({ reason: 'guest_refused',
      message: "ParcelsApp refused the lookup: its API answered NO_DATA alone on the lookup's own route, asked with a ticket from the page on the lookup's own route, after refusing a datacenter egress that asked it and a datacenter egress's ticket" });
    expect(steps).toMatchObject([{ step: 'direct', networkRoute: 'datacenter' }, { step: 'direct', networkRoute: 'default' }]);
  });

  it("reads its check of the number's form as an incomplete number, not a scan", async () => {
    const notice = { date: '2026-11-09T13:52:03+00:00', status: 'One digit is missing from the tracking number.' };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ states: [notice], status: 'transit' }));
    const error = await new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(InvalidInputError);
    expect(carrierErrorKind(error)).toBe('invalid_input');
    expect(fetcher).toHaveBeenCalledOnce();
    // A carrier's scan in those words is still a scan.
    fetcher.mockResolvedValue(reply({ states: [{ ...notice, carrier: 0 }, { date: '2026-11-08T10:00:00+00:00', status: 'Shipment information received', carrier: 0 }], carriers: ['Sample Post'], status: 'transit' }));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number)).resolves.toMatchObject({ events: expect.any(Array) });
  });

  it("leaves out its check of the number's length for a carrier it guessed, which is no scan and says nothing of the parcel", async () => {
    const typo = { date: '2026-11-09T13:52:03+00:00', status: 'You made a typo when entering the number. One more digit is needed, there must be 10 digits.' };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ states: [typo], status: 'transit' }));
    // A reply with nothing else holds no usable events: inconclusive, neither a miss nor an invalid number, and no browser retry.
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'No usable tracking events' });
    expect(fetcher).toHaveBeenCalledOnce();
    // Filed under a carrier it guessed, or worded otherwise, it is left out too, and the scans beside it stay.
    for (const status of [typo.status, 'You made a typo when entering the number.', 'Two more digits are needed, there must be 12 digits.',
      'There is a mistake in the tracking number. One more digit is needed, Colissimo tracking ID must have 13 characters, you have entered only 12.']) {
      const parsed = parseParcelsAppResponse({ carriers: ['Sample Post'], states: [{ ...typo, status, carrier: 0 },
        { date: '2026-11-08T10:00:00+00:00', status: 'Shipment information received', carrier: 0 }] }, number, identity());
      expect(parsed.events?.map((event) => event.description), status).toEqual(['Shipment information received']);
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: status }), status).toMatchObject({ kind: 'intentional_gap' });
    }
  });

  it.each([{ correctId: 'OTHER123', ...announced }, { states: [{}] }, { states: [null] }, { states: Array(1001).fill({}) }, { uuid: 'unfinished' }])('rejects aliases, malformed and intermediate replies', async (payload) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(payload));
    await expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number)).rejects.toThrow();
  });

  it('starts no retry and no browser lookup once the caller cancels', async () => {
    const controller = new AbortController();
    // The caller cancels while the request is failing.
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => {
      controller.abort(new Error('caller cancelled'));
      return Promise.reject(new TypeError('connection reset'));
    });
    const lookup = new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) })
      .fetch(number, undefined, null, null, controller.signal);
    // The interrupted request is the failure; the chain and the facade answer with the caller's reason.
    await expect(lookup).rejects.toMatchObject({ name: 'UpstreamNetworkError' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('ParcelsApp slow lookup recovery', () => {
  beforeEach(() => {
    fakeBudgetClock();
    // The ESM promise timer retains Node's clock in this Vitest environment.
    vi.spyOn(timers, 'setTimeout').mockImplementation(<T>(ms = 1, value?: T) =>
      new Promise<T>((resolve) => { setTimeout(() => resolve(value as T), ms); }));
  });
  afterEach(() => vi.restoreAllMocks());

  function timedFetch(replies: { afterMs: number; payload?: unknown; failure?: Error }[]) {
    let attempt = 0;
    return vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((resolve, reject) => {
      const reply = replies[attempt++]!;
      const signal = init!.signal!;
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        if (reply.failure) reject(reply.failure);
        else resolve(Response.json(reply.payload));
      }, reply.afterMs);
      signal.addEventListener('abort', abort, { once: true });
    }));
  }

  it('lets a cold lookup finish after the old ten-second cutoff without another request', async () => {
    const fetcher = timedFetch([{ afterMs: 12_000, payload: announced }]);
    const lookup = new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number);
    await vi.advanceTimersByTimeAsync(12_000);
    await expect(lookup).resolves.toMatchObject({ current_stage: 'registered' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('retries a POST that failed on the network once after two seconds, preserving input and both attempt records', async () => {
    const steps: StepRecord[] = [], lookups: LookupRecord[] = [];
    const recorder: StepRecorder = { step: (r) => { steps.push(r); }, lookup: (r) => { lookups.push(r); } };
    const fetcher = timedFetch([{ afterMs: 100, failure: new TypeError('connection reset') }, { afterMs: 100, payload: announced }]);
    const tracker = new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), recorder, trawl: new TrawlClient('http://browser.test', fetcher) });
    const lookup = tracker.fetch(number, undefined, ' 01234 ');
    await vi.advanceTimersByTimeAsync(2_099);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(101);
    await expect(lookup).resolves.toMatchObject({ tracking_source: 'structured-web-response', current_stage: 'registered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([API, API]);
    expect(String(fetcher.mock.calls[1]![1]!.body)).toBe(String(fetcher.mock.calls[0]![1]!.body));
    expect(new URLSearchParams(String(fetcher.mock.calls[1]![1]!.body)).get('extra[zipcode]')).toBe('01234');
    expect(steps).toMatchObject([
      { step: 'direct', outcome: 'transport' }, { step: 'retry', outcome: 'ok', fallbackFrom: 'direct' },
    ]);
    expect(lookups).toMatchObject([{ finalStep: 'retry', attempts: 2, outcome: 'ok', durationMs: 2_200 }]);
  });

  it('waits out the whole budget for a cold lookup ParcelsApp answers after 30 s', async () => {
    const fetcher = timedFetch([{ afterMs: 40_000, payload: announced }]);
    const lookup = new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number);
    await vi.advanceTimersByTimeAsync(40_000);
    await expect(lookup).resolves.toMatchObject({ tracking_source: 'structured-web-response', current_stage: 'registered' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('fails a POST ParcelsApp holds to the end of the budget without a retry or a browser lookup', async () => {
    const fetcher = timedFetch([{ afterMs: 50_000, payload: announced }, { afterMs: 100, payload: announced }]);
    const failure = expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .rejects.toMatchObject({ kind: 'transport' });
    await vi.advanceTimersByTimeAsync(45_000);
    await failure;
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('stops after two network failures without starting the same lookup again in a browser', async () => {
    const fetcher = timedFetch([
      { afterMs: 10, failure: new TypeError('connection reset') },
      { afterMs: 10, failure: new TypeError('connection reset again') },
    ]);
    const failure = expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher), trawl: new TrawlClient('http://browser.test', fetcher) }).fetch(number))
      .rejects.toMatchObject({ kind: 'transport' });
    await vi.advanceTimersByTimeAsync(2_020);
    await failure;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects an unverified alias returned by the retry', async () => {
    const fetcher = timedFetch([
      { afterMs: 10, failure: new TypeError('connection reset') },
      { afterMs: 10, payload: { ...announced, correctId: 'OTHER123' } },
    ]);
    const failure = expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number)).rejects.toThrow('unverified tracking alias');
    await vi.advanceTimersByTimeAsync(2_020);
    await failure;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not retry when a shorter caller deadline cannot accommodate the backoff', async () => {
    const fetcher = timedFetch([{ afterMs: 40_000, payload: announced }]);
    const failure = expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number, 31_000)).rejects.toMatchObject({ kind: 'transport' });
    await vi.advanceTimersByTimeAsync(31_000);
    await failure;
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('aborts the second request at the original deadline, including its backoff time', async () => {
    const fetcher = timedFetch([{ afterMs: 15_000, failure: new TypeError('connection reset') }, { afterMs: 40_000, payload: announced }]);
    const failure = expect(new ParcelsAppTracker({ fetcher: withParcelsAppPage(fetcher) }).fetch(number)).rejects.toMatchObject({ kind: 'transport' });
    await vi.advanceTimersByTimeAsync(45_000);
    await failure;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([, init]) => init!.signal!.aborted)).toBe(true);
  });
});

it('keeps a domestic Mexican town on the domestic relay clock', () => {
  const result = parseParcelsAppResponse({ carriers: ['Mexico Post'], originCode: 'MX', destinationCode: 'MX',
    states: [{ date: '2026-11-13T10:00:00Z', status: 'In transit', carrier: 0, location: 'COCULA' }],
  }, number, identity());
  expect(result.events![0]).toMatchObject({ time_zone: 'America/Mexico_City', time: '2026-11-13T16:00:00.000Z' });
});

it('keeps an empty SpeedPAK handoff unstaged', () => {
  const result = parseParcelsAppResponse({ carriers: ['SpeedPAK'], states: [
    { date: '2026-10-27T09:18:00Z', status: 'LM Carrier: [Uni Uni] , LM tracking No.: []', carrier: 0 },
  ] }, number, identity());
  expect(result.events?.[0]?.stage).not.toBe('in_transit');
  expect(result.current_stage).not.toBe('in_transit');
});

it('keeps a Moroccan pickup beside an unrelated Australian registration', () => {
  const result = parseParcelsAppResponse({ carriers: ['Australia Post', 'Morocco Post'], states: [
    { date: '2026-11-03T22:21:11Z', status: 'Shipping information received by Australia Post', location: 'EXAMPLE NSW', carrier: 0 },
    { date: '2026-11-03T10:21:00Z', status: 'Shipment picked up', location: 'Rabat, Morocco', carrier: 1 },
  ] }, number, identity());
  expect(result.events?.map(event => event.description)).toContain('Shipment picked up');
});

it("reads a scan placed in Kazakhstan alone on Kazakhstan's one clock", () => {
  // USPS's copy of Kazpost's acceptance at its Astana wall clock under ParcelsApp's UTC label: Kazpost dates it 10:46 UTC.
  const result = parseParcelsAppResponse({ carriers: ['Kazpost', 'USPS'], states: [
    { date: '2026-11-24T15:46:00Z', status: 'Acceptance', carrier: 1, location: 'KAZAKHSTAN' }] }, number, identity());
  expect(result.events?.[0]).toMatchObject({ time: '2026-11-24T10:46:00.000Z', time_zone: 'Asia/Almaty', time_zone_basis: 'place' });
});
