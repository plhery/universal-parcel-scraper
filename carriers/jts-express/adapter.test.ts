import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeTrackingprodNumber } from '../best-overnite-express/trackingprod.js';
import { adapter, JTS_API, JTS_TENANT, parseJts } from './adapter.js';
import { jtsStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

type Reply = Record<string, unknown> & { collHistories: Record<string, unknown>[]; objShipper: Record<string, unknown>; objConsignee: Record<string, unknown> };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const PRO = '20006501';
const UNKNOWN = '999999990';
const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const instance = (fetcher: typeof fetch) => adapter({
  fetcher, userAgent: 'JTS test agent', env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null,
});

describe('JTS Express tracking service', () => {
  it('reads the scans newest first, with the terminal and the consignee, and drops the signer as a place', () => {
    const result = parseJts(fixture('delivered'), PRO);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'DELIVERED (CLEAR)', last_update: null, last_update_local: '2004-06-15T08:00:00',
      expected_delivery: null, receiver_name: 'SAMPLE CONSIGNEE', receiver_address: '100 SAMPLE AVE\nMIAMI, FL 33100',
      signed_by: 'A.SAMPLE',
    });
    // JTS Express ships its own freight here, which is no sender's name.
    expect(result).not.toHaveProperty('sender_name');
    const shop = fixture('delivered');
    shop.objShipper.name = 'EXEMPLU LAMPS CO';
    expect(parseJts(shop, PRO).sender_name).toBe('EXEMPLU LAMPS CO');
    // Whoever ships to themselves is the consignee, whose name only the parcel's owner reads.
    shop.objShipper.name = 'Sample Consignee.';
    expect(parseJts(shop, PRO)).not.toHaveProperty('sender_name');
    // A shipment to Florida keeps wall clocks: only one within Pacific states is read in Pacific time.
    expect(result.events).toEqual([
      { local_time: '2004-06-15T08:00:00', description: 'DELIVERED (CLEAR)', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2004-06-10', description: 'PICKED UP (CLEAR)', stage: 'accepted', stage_source: 'carrier_map' },
      { local_time: '2004-06-10', location: 'CARSON, CA.', description: 'PICK UP MADE', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
  });

  it('reads the clocks in Pacific time within California', () => {
    const body = fixture('delivered');
    body.objConsignee.state = 'CA';
    expect(parseJts(body, PRO)).toMatchObject({ last_update: '2004-06-15T08:00:00-07:00', delivered_at: '2004-06-15T08:00:00-07:00' });
  });

  it('reads the service’s answer for a number without a shipment, for the number asked only', () => {
    expect(() => parseJts(fixture('not-found'), UNKNOWN)).toThrow(NotFoundError);
    expect(() => parseJts(fixture('not-found'), PRO)).toThrow(IndeterminateError);
    expect(() => parseJts(fixture('delivered'), '20006502')).toThrow(IndeterminateError);
  });

  it('sends eight or nine digits, padded to the nine the service gives a PRO number', () => {
    expect(normalizeTrackingprodNumber(JTS_TENANT, ' 2000 6501 ')).toBe('020006501');
    for (const number of ['2000650', '1234567890', '2000650A', '']) {
      expect(() => normalizeTrackingprodNumber(JTS_TENANT, number)).toThrow(InvalidInputError);
    }
  });

  it('asks the service as the widget does, with the caller’s signal and user agent', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    await expect(instance(fetcher).track({ number: PRO })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(JTS_API);
    expect(init).toMatchObject({ method: 'POST', body: '{"trackingType":"PRO","trackingNumber":"020006501"}' });
    expect(new Headers(init?.headers).get('User-Agent')).toBe('JTS test agent');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('tries once more after a failed connection', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply(fixture('not-found')));
    await expect(instance(flaky).track({ number: UNKNOWN })).rejects.toThrow(NotFoundError);
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('reads the PRO number from a link to the classic trace', () => {
    expect(parseTrackingInput('http://tgif.jtsexpress.com/cgi-bin/wbprotrk?wbfb=20006501&wbscac=&idbutton=Trace'))
      .toMatchObject({ trackingNumber: PRO, carrier: 'jts-express', source: 'link' });
  });

  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(jtsStage(entry.wording.toLowerCase())?.stage, entry.wording).toBe(entry.stage);
    }
  });
});
