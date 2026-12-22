import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { adapter, E_CARGO_API, normalizeECargoNumber } from './adapter.js';
import { eCargoStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// No e-Cargo reply has been seen: Orian's synthetic replies of the same Logitude tracker stand in, under e-Cargo's numbers.
const orianFixture = (name: string) => readFileSync(new URL(`../orian/fixtures/${name}`, import.meta.url), 'utf8');
const ORIAN_NUMBER = '507318264-1';
// A synthetic reference, the shape of the sample in numbers.json.
const NUMBER = 'ECSA9999990';
const KEY = 'ab12ab12ab12ab12ab12ab12ab12ab12';
const asECargo = (name: string) => orianFixture(name).replaceAll(ORIAN_NUMBER, NUMBER);
const SEARCH_URL = `${E_CARGO_API}/GetShipments?&Tenant=73&SearchKey=ecsa9999990&CaptchaCode=&CaptchaKey=`;
const SHIPMENT_URL = `${E_CARGO_API}/GetShipment/?SecurityKey=${KEY}&tenant=73`;
const EMPTY = '{"$id":"1","Shipments":[],"CaptchaRequired":false,"CaptchaImage":null,"CaptchaKey":null,"InvalidCaptcha":false}';

const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const response = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const replying = (search: string, shipment = asECargo('shipment-delivered.json')) =>
  vi.fn<typeof fetch>().mockImplementation(async (input) => response(String(input).includes('/GetShipments?') ? search : shipment));

describe('e-Cargo tracker', () => {
  it('takes a reference of letters and digits and refuses others', () => {
    expect(normalizeECargoNumber(' ecsa 999 9990 ')).toBe(NUMBER);
    for (const raw of ['EC-1', 'ECSA', 'ECSA9999990/1', 'A'.repeat(41)]) {
      expect(() => normalizeECargoNumber(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('searches e-Cargo\'s tenant with the reference in lower case, as the page does, then opens the shipment it lists', async () => {
    const fetcher = replying(asECargo('search.json'));
    const result = await carrier(fetcher).track({ number: 'ecsa9999990' });
    expect(fetcher.mock.calls.map(([input]) => String(input))).toEqual([SEARCH_URL, SHIPMENT_URL]);
    // Its map stages Created; the shared rules stage the other milestones and events they read.
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2030-03-06T14:32:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage ?? null])).toEqual([
      ['2030-03-06T14:32:00', 'Delivered', 'delivered'],
      ['2030-03-06T08:10:00', 'Out for Delivery', 'out_for_delivery'],
      ['2030-03-05T11:00:00', 'Cleared from Customs', 'in_transit'],
      ['2030-03-04T06:45:00', 'Arrived at Destination', 'in_transit'],
      ['2030-03-03T13:05:00', 'התרה מוקדמת', null],
      ['2030-03-02T10:20:00', 'Created', 'registered'],
      ['2030-03-02T10:20:00', 'Data Received', 'registered'],
    ]);
  });

  it('reads the partner\'s round, then the parcel at the distribution point where it is handed out, as waiting for collection', async () => {
    const shipment = JSON.parse(asECargo('shipment-delivered.json'));
    shipment.Milestones = shipment.Milestones.filter((milestone: { Code: string }) => !['25', '26'].includes(milestone.Code));
    shipment.Milestones.unshift({ ...shipment.Milestones[0], Id: 180, Code: '21', Name: 'Arrived at Distribution Point',
      LocalName: 'המשלוח הגיע לנקודת החלוקה', Weight: 180, Date: '2030-03-06T13:44:00' });
    shipment.Events.unshift({ ...shipment.Events[0], LocalName: 'Package at delivery point', EventDatetime: '2030-03-06T13:44:00', EventTypeId: '1-299276' },
      { ...shipment.Events[0], LocalName: 'Out for delivery', EventDatetime: '2030-03-06T07:23:00', EventTypeId: '1-75121' },
      { ...shipment.Events[0], LocalName: 'At distributor warehouse', EventDatetime: '2030-03-05T17:14:00', EventTypeId: '1-75399' });
    const result = await carrier(replying(asECargo('search.json'), JSON.stringify(shipment))).track({ number: NUMBER });
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(result.events!.slice(0, 4).map((event) => [event.description, event.stage])).toEqual([['Arrived at Distribution Point', 'ready_for_pickup'],
      ['Package at delivery point', 'ready_for_pickup'], ['Out for delivery', 'out_for_delivery'], ['At distributor warehouse', 'in_transit']]);
  });

  it('reads an empty search as not found, a CAPTCHA as a challenge and another shipment as indeterminate', async () => {
    const track = (fetcher: typeof fetch) => carrier(fetcher).track({ number: NUMBER });
    await expect(track(replying(EMPTY))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track(replying(orianFixture('search-captcha.json')))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(replying(orianFixture('search.json')))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(replying(asECargo('search.json'), orianFixture('shipment-delivered.json')))).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('recognizes a reference e-Cargo lists and declines one it does not', async () => {
    await expect(carrier(replying(asECargo('search.json'))).recognize!(NUMBER, {})).resolves.toMatchObject({ known: true, lastActivityLocal: '2030-03-06T14:32:00' });
    await expect(carrier(replying(EMPTY)).recognize!(NUMBER, {})).resolves.toEqual({ known: false });
  });

  it('records every wording its map knows with the stage it gives, and leaves the rest to the shared rules', () => {
    for (const entry of statuses.entries) {
      expect(eCargoStage(entry.code, entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'e-cargo', providerCode: entry.code, description: entry.wording.toLowerCase() }))
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(statusMapAnswer({ carrier: 'e-cargo', providerCode: '19', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(eCargoStage(null, 'Shipment details received')).toEqual({ stage: 'registered', source: 'wording:language' });
    expect(eCargoStage(null, 'Synthetic note')).toBeNull();
  });
});
