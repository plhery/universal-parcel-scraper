import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import catalog from './carrier.json' with { type: 'json' };

// The order on another courier's archived page, and a made-up number in the software's letters and digits.
const ORDER = '4041977';
const NUMBER = 'ZZ40404';
const TRACKER = 'https://apollo.e-courier.com/apollo/home/Wizard_tracking.asp';
const BRANCHES = ['https://apollocouriers.e-courier.com/apollocouriers/home/Wizard_tracking.asp', 'https://dmg.e-courier.com/dmg/home/Wizard_tracking.asp'];
const fixture = (name: string) => readFileSync(new URL(`../promed-delivery/fixtures/${name}`, import.meta.url), 'latin1');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The page a tracking link opens, then the Quick Track form's answer.
const site = (linked: string, answered: string) => vi.fn<typeof fetch>(async (_input, init) => reply(init?.method === 'POST' ? answered : linked));

describe('Apollo Couriers on e-Courier', () => {
  it('claims no shape and reads the order out of a link to its tracker', () => {
    expect(detectCarrierMatch(ORDER).candidates ?? []).not.toContain('apollo-couriers');
    for (const tracker of [TRACKER, ...BRANCHES]) {
      expect(parseTrackingInput(`${tracker}?UserGUID=&Tracking=${ORDER}`)).toMatchObject({ trackingNumber: ORDER, carrier: 'apollo-couriers' });
    }
    expect(catalog.portal.url).toBe(`${TRACKER}?UserGUID=&Tracking={trackingNumber}`);
  });

  it('reads the order a tracking link opens on its own tracker, on the courier\'s wall clocks', async () => {
    const fetcher = site(fixture('delivered.html'), '');
    await expect(adapter(environment(fetcher)).track({ number: ` ${ORDER} ` }))
      .resolves.toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2020-10-22T12:51:36' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([[`${TRACKER}?UserGUID=&Tracking=${ORDER}`, 'GET']]);
  });

  it('asks each of its accounts, link then Quick Track form, and reads their answers as not found', async () => {
    const fetcher = site(fixture('silent.html'), fixture('not-found.html'));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found', message: 'Apollo Couriers has no order under this number' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method, String(init?.body ?? '')])).toEqual([
      [`${TRACKER}?UserGUID=&Tracking=${NUMBER}`, 'GET', ''],
      [`${TRACKER}?UserGUID=`, 'POST', `Type=BTrack&Tracking=${NUMBER}`],
      ...BRANCHES.flatMap((branch) => [[`${branch}?UserGUID=&Tracking=${NUMBER}`, 'GET', ''], [`${branch}?UserGUID=`, 'POST', `Type=BTrack&Tracking=${NUMBER}`]]),
    ]);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.padEnd(31, 'B')]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
