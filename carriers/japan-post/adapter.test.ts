import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, JapanPostTracker, normalizeJapanPostNumber, parse } from './adapter.js';
import { statusMap } from './status.js';

const NUMBER = 'CN000000005JP';
const fixture = (name = 'positive') => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
function withLastStatus(wording: string): string {
  const $ = load(fixture());
  $('table[summary="履歴情報"] tr').eq(-2).children('td').eq(1).text(wording);
  return $.html();
}

describe('Japan Post result projection', () => {
  it('projects local wall times and derives each confirmed event zone separately', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_status_text: 'Final delivery', last_update: '2026-09-04T09:43:00Z', last_update_local: '2026-09-04T11:43:00', expected_delivery: null,
      service_name: 'Parcel' });
    expect(result.events).toHaveLength(5);
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'customs', 'in_transit', 'accepted']);
    expect(result.events?.[0]!.location).toBe('MALTA');
    expect(result.events?.at(-1)).toMatchObject({ location: 'EXAMPLE ORIGIN, OSAKA, 000-0000', description: 'Posting/Collection (Example details)' });
    expect(result.events?.map((event) => event.local_time)).toEqual([
      '2026-09-04T11:43:00', '2026-09-04T07:45:00', '2026-09-03T12:55:00', '2026-09-02T11:33:00', '2026-09-01T12:23:00',
    ]);
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-09-04T09:43:00Z', '2026-09-04T05:45:00Z', '2026-09-03T10:55:00Z', '2026-09-02T02:33:00Z', '2026-09-01T03:23:00Z',
    ]);
    expect(result.timezone).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|CN000000005JP/);
    expect(result.delivered_at).toBe('2026-09-04T09:43:00Z');
    expect(Object.keys(result).sort()).toEqual(['current_stage', 'delivered_at', 'destination_country', 'events', 'expected_delivery', 'last_status_text', 'last_update',
      'last_update_local', 'service_name', 'status']);
  });

  it("names the destination by the rows of its own post, never by the issuer's", () => {
    const rows = (html: string, edit: (row: ReturnType<ReturnType<typeof load>>, index: number) => void) => {
      const $ = load(html);
      $('table[summary="履歴情報"] tr').filter((_, row) => $(row).children('td').length === 5).each((index, row) => edit($(row), index));
      return $.html();
    };
    expect(parse(fixture(), NUMBER).destination_country).toBe('MT');
    const abroad = (country: string) => rows(fixture(), (row, index) => { if (index > 1) row.children('td').eq(4).text(country); });
    expect(parse(abroad('KOREA REP'), NUMBER).destination_country).toBe('KR');
    expect(parse(abroad('UNITED STATES OF AMERICA'), NUMBER).destination_country).toBe('US');
    // Not yet abroad, and back in Japan.
    const dispatched = rows(fixture(), (row, index) => { if (index > 1) { row.next().remove(); row.remove(); } });
    expect(parse(dispatched, NUMBER).destination_country).toBeUndefined();
    const returned = rows(fixture(), (row, index) => { if (index === 4) row.children('td').eq(4).text('OSAKA'); });
    expect(parse(returned, NUMBER).destination_country).toBe('MT');
    // An item sent to Japan: the origin's export customs is not the destination's.
    const inbound = rows(fixture().replace('CN 000 000 005 JP', 'CN 000 000 005 MT'), (row, index) => {
      row.children('td').eq(1).text(['Posting/Collection', 'Item presented to export Customs', 'Arrival at inward office of exchange', 'Processing at delivery Post Office', 'Final delivery'][index]!);
      row.children('td').eq(4).text(index > 1 ? 'TOKYO' : 'MALTA');
    });
    expect(parse(inbound, 'CN000000005MT').destination_country).toBe('JP');
    expect(parse(fixture('domestic'), '000000000005').destination_country).toBeUndefined();
  });

  it('reads the domestic two-row details table, Japanese prefecture clocks and the designated delivery slot', () => {
    const result = normalizeCarrierResult(parse(fixture('domestic'), '000000000005'));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'Processing at delivery Post Office (Example details)', last_update: '2026-09-02T21:11:00Z',
      last_update_local: '2026-09-03T06:11:00', expected_delivery: '2026-09-03 14:00–16:00', service_name: 'Yu-Pack' });
    expect(result.events?.map((event) => [event.time, event.location])).toEqual([
      ['2026-09-02T21:11:00Z', 'EXAMPLE DELIVERY, HOKKAIDO, 000-0000'],
      ['2026-09-02T03:27:00Z', 'EXAMPLE HUB, HOKKAIDO, 000-0000'],
      ['2026-09-01T10:15:00Z', 'EXAMPLE ORIGIN, CHIBA, 000-0000'],
    ]);
    expect(result.delivered_at).toBeUndefined();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|60 size/);
  });

  it('sets the kind of office apart from the name the portal writes it onto', () => {
    const $ = load(fixture('domestic'));
    const row = $('table[summary="履歴情報"] tr').eq(-2).children('td');
    row.eq(3).text('EXAMPLEpostoffice COUNTERbranchoffice');
    expect(parse($.html(), '000000000005').events?.[0]!.location)
      .toBe('EXAMPLE post office COUNTER branch office, HOKKAIDO, 000-0000');
  });

  it('shows what the details column adds after the label, which alone gives the stage', () => {
    const $ = load(fixture('domestic'));
    const row = $('table[summary="履歴情報"] tr').eq(-2).children('td');
    row.eq(1).text('Absence. Attempted delivery.');
    row.eq(2).text('Example reason');
    const result = parse($.html(), '000000000005');
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Absence. Attempted delivery. (Example reason)' });
    expect(statusMap.stage(null, 'absence. attempted delivery. (example reason)')).toBe('failed_attempt');
    row.eq(2).text('Absence. Attempted delivery.');
    expect(parse($.html(), '000000000005').last_status_text).toBe('Absence. Attempted delivery.');
    // A held item's period comes as a heading, with its value or without one.
    row.eq(1).text('Retention');
    row.eq(2).text('Retention period:');
    expect(parse($.html(), '000000000005').last_status_text).toBe('Retention');
    row.eq(2).text('Retention period: 09/10/2026');
    expect(parse($.html(), '000000000005').last_status_text).toBe('Retention (Retention period: 09/10/2026)');
  });

  it.each([
    ['From 14:00 to 16:00', '09/03/2026', '2026-09-03 14:00–16:00'],
    ['From 8:00 to 12:00', '09/03/2026', '2026-09-03 08:00–12:00'],
    ['None', '09/03/2026', '2026-09-03'],
    ['From 16:00 to 14:00', '09/03/2026', '2026-09-03'],
    ['From 14:00 to 16:00', '09/02/2026', null],
    ['From 14:00 to 16:00', 'None', null],
    ['From 14:00 to 16:00', '02/30/2026', null],
  ])('reads slot %s on designated day %s as the estimate %s', (slot, day, expected) => {
    const $ = load(fixture('domestic'));
    const values = $('table[summary="配達状況詳細"] tr').eq(1).children('td');
    values.eq(4).text(day);
    values.eq(5).text(slot);
    expect(parse($.html(), '000000000005').expected_delivery).toBe(expected);
  });

  it.each([
    ['Final delivery', 'delivered'],
    ['Final delivery - Collected at counter', 'delivered'],
    ['Retention', 'in_transit'],
  ])('maps the domestic %s row and clears the estimate once delivered', (wording, stage) => {
    const $ = load(fixture('domestic'));
    const history = $('table[summary="履歴情報"]');
    const pair = history.find('tr').slice(-2).clone();
    pair.first().children('td').eq(0).text('09/03/2026 15:02');
    pair.first().children('td').eq(1).text(wording);
    history.append(pair);
    const result = parse($.html(), '000000000005');
    expect(result.current_stage).toBe(stage);
    expect(result.expected_delivery).toBe(stage === 'delivered' ? null : '2026-09-03 14:00–16:00');
    expect(result.delivered_at ?? null).toBe(stage === 'delivered' ? '2026-09-03T06:02:00Z' : null);
  });

  it('reads the arrival at a collection point as ready for pickup and clears the estimate', () => {
    const $ = load(fixture('domestic'));
    const history = $('table[summary="履歴情報"]');
    const pair = history.find('tr').slice(-2).clone();
    pair.first().children('td').eq(0).text('09/03/2026 15:02');
    pair.first().children('td').eq(1).text('Item arrival at collection point for pick-up');
    history.append(pair);
    const result = parse($.html(), '000000000005');
    expect(result.current_stage).toBe('ready_for_pickup');
    expect(result.expected_delivery).toBeNull();
  });

  it.each(['missing-value-row', 'uneven-pair', 'second-item-number', 'value-in-heading-row'])('rejects a %s details table', (mode) => {
    const $ = load(fixture('domestic'));
    const rows = $('table[summary="配達状況詳細"] tr');
    if (mode === 'missing-value-row') rows.last().remove();
    if (mode === 'uneven-pair') rows.last().children('td').last().remove();
    if (mode === 'second-item-number') rows.eq(2).children('th').eq(1).text('Item number');
    if (mode === 'value-in-heading-row') rows.eq(2).children('th').first().replaceWith('<td>EXAMPLE</td>');
    expect(() => parse($.html(), '000000000005')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('preserves carrier order across foreign clock changes and date-only precision', () => {
    const $ = load(fixture());
    $('table[summary="履歴情報"] tr').eq(-2).children('td').eq(0).text('09/01/2026');
    const result = parse($.html(), NUMBER);
    expect(result.last_update).toBeNull();
    expect(result.last_update_local).toBe('2026-09-01');
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-09-01' });
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(result.status).toBe('delivered');
  });

  it('supports the documented domestic number shape without changing tracking identity', () => {
    const html = fixture().replace('CN 000 000 005 JP', '0000-0000-005').replace('Prefecture / Country', 'Prefecture');
    expect(parse(html, '00000000005').events).toHaveLength(5);
    expect(normalizeJapanPostNumber('cn 000.000-005 jp')).toBe(NUMBER);
  });

  it.each([
    ['GERMANY', '2026-09-04T09:43:00Z'],
    ['ITALY', '2026-09-04T09:43:00Z'],
    ['UNITED KINGDOM', '2026-09-04T10:43:00Z'],
    ['BELARUS', '2026-09-04T08:43:00Z'],
    ['KAZAKHSTAN', '2026-09-04T06:43:00Z'],
    ['THAILAND', '2026-09-04T04:43:00Z'],
    ['SINGAPORE', '2026-09-04T03:43:00Z'],
    ['KOREA REP', '2026-09-04T02:43:00Z'],
    ['HONG KONG', '2026-09-04T03:43:00Z'],
    ['REPUBLIC OF SERBIA', '2026-09-04T09:43:00Z'],
    ['Japan', '2026-09-04T02:43:00Z'],
  ])('dates a %s row on its own country clock and takes it as the last update', (region, instant) => {
    const $ = load(fixture());
    $('table[summary="履歴情報"] tr').eq(-2).children('td').eq(4).text(region);
    const result = parse($.html(), NUMBER);
    expect(result).toMatchObject({ last_update: instant, last_update_local: '2026-09-04T11:43:00', delivered_at: instant });
    expect(result.events?.[0]).toMatchObject({ time: instant, local_time: '2026-09-04T11:43:00', location: region });
    expect(result.events?.[1]!.time).toBe('2026-09-04T05:45:00Z');
  });

  it.each(['UNITED STATES OF AMERICA', 'CANADA', 'GEORGIA', 'SPAIN', 'PORTUGAL', 'FRANCE', 'UNKNOWN', ''])(
    'retains %s wall time without a guessed timezone', (region) => {
      const $ = load(fixture());
      $('table[summary="履歴情報"] tr').eq(-2).children('td').eq(4).text(region);
      const result = parse($.html(), NUMBER);
      expect(result.last_update).toBeNull();
      expect(result.last_update_local).toBe('2026-09-04T11:43:00');
      expect(result.delivered_at).toBeUndefined();
      expect(result.status).toBe('delivered');
      expect(result.events?.[0]!.time).toBeUndefined();
      expect(result.events?.[0]!.local_time).toBe('2026-09-04T11:43:00');
      expect(result.events?.[1]!.time).toBe('2026-09-04T05:45:00Z');
    },
  );

  it('dates a Spanish row at the Madrid office of exchange on the mainland clock and keeps other Spanish rows local', () => {
    const $ = load(fixture());
    const rows = $('table[summary="履歴情報"] tr');
    const [customs, out, delivery] = [-6, -4, -2].map((index) => rows.eq(index).children('td'));
    customs!.eq(3).text('MADRID AP');
    customs!.eq(4).text('SPAIN');
    out!.eq(3).text('LAS PALMAS');
    out!.eq(4).text('SPAIN');
    delivery!.eq(4).text('SPAIN');
    const result = parse($.html(), NUMBER);
    expect(result.events?.slice(0, 3).map((event) => [event.time, event.location])).toEqual([
      [undefined, 'SPAIN'],
      [undefined, 'LAS PALMAS, SPAIN'],
      ['2026-09-03T10:55:00Z', 'MADRID AP, SPAIN'],
    ]);
    expect(result.last_update).toBeNull();
    // Only Spain's own office settles the zone: the name under another country does not.
    customs!.eq(4).text('PORTUGAL');
    expect(parse($.html(), NUMBER).events?.[2]!.time).toBeUndefined();
  });

  it('dates each overseas row by its own country and never by the office, the next row or the destination', () => {
    const $ = load(fixture());
    const rows = $('table[summary="履歴情報"] tr');
    const [customs, out, delivery] = [-6, -4, -2].map((index) => rows.eq(index).children('td'));
    customs!.eq(4).text('LITHUANIA');
    out!.eq(3).text('SINGAPORE');
    out!.eq(4).empty();
    delivery!.eq(4).text('BELARUS');
    const result = parse($.html(), NUMBER);
    expect(result.events?.slice(0, 3).map((event) => [event.time, event.location])).toEqual([
      ['2026-09-04T08:43:00Z', 'BELARUS'],
      [undefined, 'SINGAPORE'],
      ['2026-09-03T09:55:00Z', 'EXAMPLE IMPORT, LITHUANIA'],
    ]);
    expect(result).toMatchObject({ last_update: '2026-09-04T08:43:00Z', delivered_at: '2026-09-04T08:43:00Z' });
  });

  it.each([
    ['MALTA', '03/29/2026 02:30', null],
    ['MALTA', '10/25/2026 02:30', null],
    ['MALTA', '01/10/2026 11:43', '2026-01-10T10:43:00Z'],
    ['MALTA', '07/10/2026 11:43', '2026-07-10T09:43:00Z'],
    ['GERMANY', '10/25/2026 02:30', null],
    ['UNITED KINGDOM', '03/29/2026 01:30', null],
    ['UNITED KINGDOM', '10/25/2026 01:30', null],
    ['UNITED KINGDOM', '01/10/2026 11:43', '2026-01-10T11:43:00Z'],
    ['GERMANY', '09/04/2026', null],
  ])('preserves %s timezone uncertainty and seasonal offsets for %s', (region, raw, instant) => {
    const $ = load(fixture());
    const cells = $('table[summary="履歴情報"] tr').eq(-2).children('td');
    cells.eq(0).text(raw);
    cells.eq(4).text(region);
    const result = parse($.html(), NUMBER);
    expect(result.last_update).toBe(instant);
    expect(result.delivered_at ?? null).toBe(instant);
    expect(result.events?.[0]!.time ?? null).toBe(instant);
    expect(result.events?.[0]!.local_time).toEqual(expect.any(String));
  });

  it('recognizes explicit Japan country labels without using the office as timezone evidence', () => {
    const $ = load(fixture());
    const cells = $('table[summary="履歴情報"] tr').eq(-2).children('td');
    cells.eq(3).text('OSAKA');
    cells.eq(4).text('JAPAN');
    expect(parse($.html(), NUMBER).last_update).toBe('2026-09-04T02:43:00Z');
    cells.eq(4).empty();
    expect(parse($.html(), NUMBER).last_update).toBeNull();
  });

  it.each(['different', 'duplicate', 'missing', 'echo-only'])('rejects %s shipment identity', (mode) => {
    const $ = load(fixture());
    if (mode === 'different') $('table[summary="配達状況詳細"] td').first().text('CN123456785JP');
    if (mode === 'duplicate') $('body').append($('table[summary="配達状況詳細"]').clone());
    if (mode === 'missing' || mode === 'echo-only') $('table[summary="配達状況詳細"]').remove();
    if (mode === 'echo-only') $('body').prepend(`<input name="reqCodeNo1" value="${NUMBER}">`);
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('recognizes only an identity-bound official not-found result', () => {
    expect(() => parse(fixture('absent'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(fixture('absent').replace(NUMBER, 'CN123456785JP'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(fixture('absent').replace('Your item was not found.', 'Service unavailable.'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(fixture('absent') + fixture(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the portal maintenance page as maintenance, never as an absent item', async () => {
    expect(() => parse(fixture('maintenance'), NUMBER)).toThrow(expect.objectContaining({ kind: 'maintenance' }));
    const answering = adapter({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture('maintenance'))),
      trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(answering.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'maintenance' });
  });

  it.each(['header', 'missing-row', 'missing-cell', 'bad-rowspan', 'bad-date', 'empty-status', 'empty-history', 'duplicate-history'])(
    'rejects %s schema drift rather than reporting stale progress', (mode) => {
      const $ = load(fixture());
      const history = $('table[summary="履歴情報"]');
      if (mode === 'header') history.find('th').eq(1).text('Changed header');
      if (mode === 'missing-row') history.find('tr').last().remove();
      if (mode === 'missing-cell') history.find('tr').eq(-2).children('td').last().remove();
      if (mode === 'bad-rowspan') history.find('tr').eq(-2).children('td').first().attr('rowspan', '3');
      if (mode === 'bad-date') history.find('tr').eq(-2).children('td').first().text('02/30/2026 11:43');
      if (mode === 'empty-status') history.find('tr').eq(-2).children('td').eq(1).empty();
      if (mode === 'empty-history') history.find('tr').filter((_, row) => $(row).children('td').length > 0).remove();
      if (mode === 'duplicate-history') $('body').append(history.clone());
      expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    },
  );

  it('keeps challenges and generic HTML separate from item absence', () => {
    expect(() => parse('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse('<html>Maintenance</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each([
    ['Item returned from import Customs', 'in_transit', 'in_transit'],
    ['Item out of sorting centre', 'in_transit', 'in_transit'],
    ['Item held at delivery depot/delivery office', 'in_transit', 'in_transit'],
    ['Returned to sender', 'exception', 'exception'],
    ['Returned to Sender', 'exception', 'exception'],
    ['Held by import Customs', 'in_transit', 'customs'],
    ['Item presented to export Customs', 'in_transit', 'customs'],
    ['Item held by export Customs', 'in_transit', 'customs'],
    ['Item returned from export Customs', 'in_transit', 'in_transit'],
    ['Import stopped', 'exception', 'exception'],
    ['Item into sorting centre', 'in_transit', 'in_transit'],
    ['Absence. Attempted delivery.', 'exception', 'failed_attempt'],
    ['Office closed. Retention.', 'exception', 'failed_attempt'],
    ['Item out for physical delivery', 'out_for_delivery', 'out_for_delivery'],
    ['Final delivery', 'delivered', 'delivered'],
  ])('maps %s independently of previous events', (wording, status, stage) => {
    const result = parse(withLastStatus(wording), NUMBER);
    expect(result).toMatchObject({ status, current_stage: stage });
    expect(result.events?.at(-1)?.stage).toBe('accepted');
  });

  it.each([
    ['Item returned from import Customs', 'delivered', 'delivered', 'Final delivery'],
    ['Item held at delivery depot/delivery office', 'delivered', 'delivered', 'Final delivery'],
    ['Returned to sender', 'exception', 'exception', 'Returned to sender'],
    ['Absence. Attempted delivery.', 'exception', 'failed_attempt', 'Absence. Attempted delivery.'],
  ])('keeps the delivery against a later %s unless it is a return or a problem', (wording, status, stage, text) => {
    const $ = load(fixture());
    const history = $('table[summary="履歴情報"] tbody');
    const pair = history.children('tr').slice(-2).clone();
    pair.first().children('td').eq(0).text('09/04/2026 12:43');
    pair.first().children('td').eq(1).text(wording);
    history.append(pair);
    const result = parse($.html(), NUMBER);
    expect(result).toMatchObject({ status, current_stage: stage, last_status_text: text,
      last_update: '2026-09-04T10:43:00Z', last_update_local: '2026-09-04T12:43:00' });
    expect(result.events?.[0]!.description).toBe(wording);
    expect(result.delivered_at).toBe(stage === 'delivered' ? '2026-09-04T09:43:00Z' : undefined);
  });

  it.each(['Not delivered', 'Delivery expected tomorrow', 'New upstream wording'])('keeps unknown wording %s visible without invented progress', (wording) => {
    const result = parse(withLastStatus(wording), NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: wording });
    expect(result.current_stage).toBeUndefined();
    expect(result.events?.[0]!.stage).toBeUndefined();
  });

  it('reads the rows of an item its own post has back as its way to the sender', () => {
    // Refused abroad, back at an office of exchange in Japan, then delivered to the sender.
    const back = (labels: readonly string[]) => {
      const $ = load(fixture());
      const rows = $('table[summary="履歴情報"] tr').filter((_, row) => $(row).children('td').length === 5);
      labels.forEach((label, index) => {
        rows.eq(index + 5 - labels.length).children('td').eq(1).text(label);
        if (index > 0) rows.eq(index + 5 - labels.length).children('td').eq(4).text('KANAGAWA');
      });
      return parse($.html(), NUMBER);
    };
    const returned = back(['Import stopped', 'Arrival at inward office of exchange', 'Departure from inward office of exchange', 'Final delivery']);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Final delivery' });
    expect(returned.delivered_at).toBeUndefined();
    expect(returned.events!.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'exception', 'accepted']);
    expect(back(['Import stopped', 'Return to sender', 'Departure from inward office of exchange']))
      .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Departure from inward office of exchange' });
    // Gone astray back to Japan and sent abroad again, or labelled a return and delivered abroad after all.
    const abroad = (rowsOf: readonly (readonly [string, string])[]) => {
      const $ = load(fixture());
      const rows = $('table[summary="履歴情報"] tr').filter((_, row) => $(row).children('td').length === 5);
      rowsOf.forEach(([label, region], index) => {
        rows.eq(index + 5 - rowsOf.length).children('td').eq(1).text(label);
        rows.eq(index + 5 - rowsOf.length).children('td').eq(4).text(region);
      });
      return parse($.html(), NUMBER);
    };
    const again = abroad([['Arrival at inward office of exchange', 'TOKYO'], ['Dispatch from outward office of exchange', 'TOKYO'],
      ['Arrival at inward office of exchange', 'GERMANY'], ['Final delivery', 'GERMANY']]);
    expect(again).toMatchObject({ status: 'delivered', current_stage: 'delivered', destination_country: 'DE' });
    expect(again.events!.map((event) => event.stage)).toEqual(['delivered', 'in_transit', 'in_transit', 'exception', 'accepted']);
    expect(abroad([['Returned to Sender', 'GERMANY'], ['Final delivery', 'GERMANY']]))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(abroad([['Returned to Sender', 'GERMANY'], ['Dispatch from outward office of exchange', 'GERMANY']]))
      .toMatchObject({ status: 'exception', current_stage: 'exception' });
    // Refused by customs abroad, it leaves that country for its sender; an item customs did not refuse travels on.
    expect(abroad([['Import stopped', 'GERMANY'], ['Dispatch from outward office of exchange', 'GERMANY']]))
      .toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ return_state: 'under_way' }, {}, {}, {}, {}] });
    expect(abroad([['In Customs', 'GERMANY'], ['Dispatch from outward office of exchange', 'GERMANY']]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // Its sender has it kept at another office before collecting it.
    expect(abroad([['Return to sender', 'GERMANY'], ['Arrival at inward office of exchange', 'TOKYO'], ['A request for re-delivery was received.', 'TOKYO'],
      ['Redirection', 'TOKYO']]).events!.slice(0, 2).map((event) => event.stage)).toEqual(['exception', 'exception']);
    // An office abroad sends the item back; the issuer's own has it back with its sender.
    expect(abroad([['Returned to sender', 'GERMANY']])).toMatchObject({ current_stage: 'exception', events: [{ return_state: 'under_way' }, {}, {}, {}, {}] });
    expect(abroad([['Returned to sender', 'TOKYO']])).toMatchObject({ status: 'exception', current_stage: 'returned' });
    // An item sent to Japan enters it by the same office, on its way to its recipient.
    const $ = load(fixture().replace('CN 000 000 005 JP', 'CN 000 000 005 MT'));
    $('table[summary="履歴情報"] tr').eq(-2).children('td').eq(1).text('Arrival at inward office of exchange');
    $('table[summary="履歴情報"] tr').eq(-2).children('td').eq(4).text('KANAGAWA');
    expect(parse($.html(), 'CN000000005MT')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('deduplicates exact scans and bounds returned history', () => {
    const $ = load(fixture());
    const history = $('table[summary="履歴情報"] tbody');
    const pair = history.children('tr').slice(-2);
    history.append(pair.clone());
    expect(parse($.html(), NUMBER).events).toHaveLength(5);
    for (let i = 0; i < 105; i++) {
      const event = pair.first().clone();
      event.children('td').eq(3).text(`Example office ${i}`);
      history.append(event, pair.last().clone());
    }
    const result = parse($.html(), NUMBER);
    expect(result.events).toHaveLength(100);
    expect(result.events?.[0]!.location).toBe('Example office 104, MALTA');
  });

  it('backs every declared capability with a synthetic fixture', () => {
    const result = parse(fixture(), NUMBER);
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)),
      eta: Boolean(parse(fixture('domestic'), '000000000005').expected_delivery), delivered_at: Boolean(result.delivered_at),
      service_name: Boolean(result.service_name) };
    const capabilities = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities as string[];
    for (const capability of capabilities) expect(checks[capability], capability).toBe(true);
  });
});

describe('Japan Post retrieval', () => {
  it('uses one fresh bounded GET per lookup without credentials or bootstrap', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture()));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    expect(instance.id).toBe('japan-post');
    expect(instance.steps).toEqual(['direct']);
    await expect(instance.track({ number: 'cn 000.000-005 jp' })).resolves.toMatchObject({ status: 'delivered' });
    await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toBe(`https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1=${NUMBER}&locale=en`);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
      expect(new Headers(init?.headers).has('Cookie')).toBe(false);
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it.each(['UL000000005JP', 'CN000000000JP', '12345', 'TRACK&reqCodeNo2=123', ''])('rejects unsupported input %s before I/O', async (number) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new JapanPostTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance'], [404, 'transport'], [410, 'transport']])(
    'does not confuse HTTP %s with item absence', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
      await expect(new JapanPostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it('propagates pre-abort, in-flight cancellation and fractional deadline budgets', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new JapanPostTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const abort = new AbortController();
    const cancelled = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      abort.abort();
      init?.signal?.throwIfAborted();
      return new Response(fixture());
    });
    await expect(new JapanPostTracker({ fetcher: cancelled }).fetch(NUMBER, { signal: abort.signal })).rejects.toThrow();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>((resolve) => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted();
      return new Response(fixture());
    });
    await expect(new JapanPostTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('is asked with Sagawa and Yamato about twelve digits passing mod 7 from Japan, and recognizes from the same lookup', async () => {
    // Synthetic: the first eleven digits leave 4 divided by seven.
    expect(recognitionAskedCarriers('100000000004', { countryHint: 'JP' }).slice(0, 3)).toEqual(['sagawa', 'yamato', 'japan-post']);
    expect(recognitionAskedCarriers('100000000004', { countryHint: 'FR' })).not.toContain('yamato');
    expect(recognitionAskedCarriers('100000000005', { countryHint: 'JP' })).not.toContain('japan-post');
    const answering = (body: string) => adapter({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(body)),
      trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(answering(fixture('domestic')).recognize!('000000000005')).resolves.toMatchObject({ known: true });
    await expect(answering(fixture('absent')).recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(answering(fixture()).recognize!('UL000000005JP')).resolves.toEqual({ known: false });
  });

  it('enforces the streaming response byte limit', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new JapanPostTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
