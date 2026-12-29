import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, cathayPageUrl } from './adapter.js';
import numbers from './numbers.json' with { type: 'json' };
import { cathayWaybill, parseCathay } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const WAYBILL = numbers.records[0]!.number;
const page = readFileSync(new URL('./fixtures/export.html', import.meta.url), 'utf8');
/** A section as the terminal heads it, its rows of "CX902 |17 OCT 2024 |11:55 (ATA)", pieces and weight. */
const section = (title: string, ...rows: string[][]) => `<table><tr><td></td><td><h3 class="mB0">${title}</h3></td></tr>${rows.map(([when = '', pieces = '', weight = '']) => {
  const [flight = '', day = '', clock = ''] = when.split('|');
  return `<tr><td><p>${flight ? `<strong>${flight}</strong>` : ''}<span>${day}</span><span>${clock}</span></p></td><td><p>${pieces}</p></td><td><p>${weight}</p></td></tr>`;
}).join('')}</table>`;
const shipment = (...sections: string[]) => `<div class="awbResult"><h3>Master AWB</h3><h1>${WAYBILL}</h1><table class="table2"><tr><th>AWB Type</th></tr><tr><td>Import</td></tr></table>${sections.join('')}</div>`;
const refused = (waybill: string, reason = `AWB ${waybill.replace('-', '')} is not found.`) =>
  `<div class="awbResult"><h3>Master AWB</h3><h1>${waybill}</h1><table class="table2"><tr><th>Reject Reason</th></tr><tr><td>${reason}</td></tr></table></div>`;
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Cathay Cargo air waybills', () => {
  it('reads a waybill that left Hong Kong, by its actual clocks', () => {
    const result = parseCathay(page, WAYBILL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Departure Flight CX901',
      last_update: null, last_update_local: '2024-10-16T09:05:00', weight_kg: 479, destination_country: 'PH', history_truncated: true });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.provider_code, event.stage])).toEqual([
      ['2024-10-16T09:05:00', 'Departure Flight CX901', 'HKG', 'DEP', 'in_transit'],
      ['2024-10-15T03:44:00', 'Received from Shipper', 'HKG', 'RCS', 'accepted'],
    ]);
    expect(dateLocalClocks('cathay-cargo', result).events![0]).toMatchObject({ time: '2024-10-16T09:05:00+08:00', time_zone_basis: 'place' });
  });

  it('reads goods off a flight by their receipt, in the column after the pieces and the weight', () => {
    const row = (...cells: string[]) => `<tr>${cells.map((cell) => `<td scope="col"><p>${cell}</p></td>`).join('')}</tr>`;
    const landed = (receipt: string, flight = 'CX904') => `<table><tr><td></td><td><h3 class="mB0">Received from Flight (RCF)</h3></td></tr>${row('Arrived On', 'Pieces', 'Received Wt', 'Received On')}${
      row(`<strong>${flight}</strong><span>16 OCT 2024 </span>`, '6', '479.0', receipt)}</table>`;
    const receipt = '16 OCT 2024 <span>18:20</span>';
    const result = parseCathay(shipment(landed(receipt), section('Departure Flight (DEP)', ['CX901|17 OCT 2024 |09:00 (STD)', '6', '479.0'], ['|17 OCT 2024 |09:05 (ATD)'])), WAYBILL);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Departure Flight CX901', weight_kg: 479 });
    expect(result.events!.map((event) => [event.local_time, event.description, event.provider_code, event.stage])).toEqual([
      ['2024-10-17T09:05:00', 'Departure Flight CX901', 'DEP', 'in_transit'],
      ['2024-10-16T18:20:00', 'Received from Flight CX904', 'RCF', 'in_transit'],
    ]);
    expect(parseCathay(shipment(landed(receipt)), WAYBILL)).toMatchObject({ current_stage: 'in_transit', last_update_local: '2024-10-16T18:20:00' });
    expect(() => parseCathay(shipment(landed('')), WAYBILL)).toThrow(expect.objectContaining({ reason: 'listed' }));
  });

  it('delivers a waybill once every piece is, over its flights', () => {
    const arrivals = section('Arrival Flight (ARR)', ['CX902|17 OCT 2024 |11:55 (STA)', '4', '300.0'], ['|17 OCT 2024 |12:05 (ATA)'], ['CX904|18 OCT 2024 |11:55 (STA)', '2', '179.0'], ['|18 OCT 2024 |12:10 (ATA)']);
    const received = section('Received from Flight (RCF)', ['|18 OCT 2024 |15:00', '6', '479.0']);
    const part = section('Delivered (DLV)', ['|19 OCT 2024 |09:30', '4', '300.0']);
    const partial = parseCathay(shipment(arrivals, received, part), WAYBILL);
    expect(partial).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivered', weight_kg: 479 });
    expect(partial.events!.map((event) => event.description)).toEqual(['Delivered', 'Received from Flight', 'Arrival Flight CX904', 'Arrival Flight CX902']);
    expect(parseCathay(shipment(arrivals, received, section('Delivered (DLV)', ['|19 OCT 2024 |09:30', '4', '300.0'], ['|19 OCT 2024 |14:00', '2', '179.0'])), WAYBILL))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2024-10-19T14:00:00' });
  });

  it('keeps a milestone it does not know unstaged', () => {
    const result = parseCathay(shipment(section('Received from Shipper (RCS)', ['|15 OCT 2024 |03:44', '6', '479.0']), section('Customs Hold (CCD)', ['|15 OCT 2024 |05:00', '6', '479.0'])), WAYBILL);
    expect(result).toMatchObject({ current_stage: 'accepted', last_status_text: 'Customs Hold' });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('keeps a waybill the terminal does not hold, one only planned and an unreadable page apart', () => {
    const missing = (() => { try { return parseCathay(refused(WAYBILL), WAYBILL); } catch (error) { return error; } })();
    expect(missing).toBeInstanceOf(NoHistoryError);
    expect(missing).toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(() => parseCathay(shipment(section('Departure Flight (DEP)', ['CX901|16 OCT 2024 |09:00 (STD)', '6', '479.0'])), WAYBILL)).toThrow(expect.objectContaining({ reason: 'listed' }));
    expect(() => parseCathay(refused('160-12345675'), WAYBILL)).toThrow(IndeterminateError);
    expect(() => parseCathay(refused(WAYBILL, 'System is busy'), WAYBILL)).toThrow(/turned the waybill away/);
    for (const body of ['', 'nope', '<div class="awbResult"></div>', shipment(), shipment(section('Received from Shipper (RCS)', ['|31 FEB 2024 |03:44', '6', '479.0']))]) {
      expect(() => parseCathay(body, WAYBILL), body.slice(-60)).toThrow(SchemaError);
    }
  });

  it('asks the page for the whole waybill, and turns away another airline’s', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(page));
    for (const raw of [WAYBILL, WAYBILL.replace('-', ''), WAYBILL.slice(4)]) await expect(tracker(fetcher).track({ number: raw })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(new Set(fetcher.mock.calls.map(([url]) => url))).toEqual(new Set([cathayPageUrl(WAYBILL)]));
    expect(cathayPageUrl('160-12345675')).toBe('https://www.cathaycargoterminal.com/en-us/Shipment-Tracking/AWBPrefix/160/AWBSuffix/12345675');
    fetcher.mockClear();
    for (const raw of ['157-12345675', '160-12345676', '1601234567', '']) await expect(tracker(fetcher).track({ number: raw }), raw).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(cathayWaybill('160 1234 5675')).toBe('160-12345675');
  });

  it('recognizes a waybill the terminal holds, and reads a refusal as one', async () => {
    await expect(tracker(async () => new Response(page)).recognize!(WAYBILL.replace('-', ''))).resolves.toMatchObject({ known: true });
    await expect(tracker(async () => new Response(refused('160-12345675'))).recognize!('16012345675')).resolves.toMatchObject({ known: false });
    await expect(tracker(async () => new Response('denied', { status: 403 })).track({ number: WAYBILL })).rejects.toBeInstanceOf(ChallengeError);
    expect(detectCarrierMatch('16012345675')).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['cathay-cargo']) });
  });

  it('maps every status it stages', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'cathay-cargo', providerCode: entry.code, description: entry.wording }), entry.code)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});
