import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizePickupMtaaniNumber, parsePickupMtaaniReply, PICKUP_MTAANI_PAGE, pickupMtaaniCaseLost, pickupMtaaniCode, pickupMtaaniLookup,
  pickupMtaaniState, PickupMtaaniTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const agent = fixture('found-agent.json');
const doorstep = fixture('found-doorstep.json');
const missing = fixture('not-found.json');
const POINT = 'PUM-AGN-STR-C0jaQ';
const DOOR = 'PUM-DOR-SIE-Q94sV';
const link = (code: string, query = '') => `https://new.pickupmtaani.com/track-package?package=${code}${query}`;
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const reply = (category: string, rows: unknown, more: Record<string, unknown> = {}) =>
  JSON.stringify({ success: true, packageDetails: { category, type: category, state: 'x', trackId: POINT, ...more }, tracks: { descriptions: rows } });

describe('Pickup Mtaani replies', () => {
  it("reads a pickup-point parcel's rows newest first, worded by their states, without the release code's row", () => {
    const result = parsePickupMtaaniReply(agent, POINT);
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage ?? null])).toEqual([
      ['2024-02-24T12:34:53.445Z', 'Collected', 'collected', 'delivered'],
      ['2024-02-24T08:40:24.513Z', 'Ready for collection', 'delivered', 'ready_for_pickup'],
      ['2024-02-24T07:06:50.074Z', 'On the way to pickup point', 'warehouse-transit', 'in_transit'],
      ['2024-02-23T14:46:27.745Z', 'At sorting hub', 'assigned-warehouse', 'in_transit'],
      ['2024-02-23T14:34:31.099Z', 'Delivery paid', 'paid', null],
      ['2024-02-23T14:33:56.844Z', 'Order submitted', 'request', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'collected',
      last_status_text: 'Collected', last_update: '2024-02-24T12:34:53.445Z', delivered_at: '2024-02-24T12:34:53.445Z',
      sender_name: 'Example Shop', pickup_point: 'ARCADELINK\nDONHOLM', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/private|Release/);
    // The code is of no use once the parcel is collected.
    expect(result).not.toHaveProperty('pickup_code');
  });

  it('gives the release code while the parcel waits at its pickup point', () => {
    const sent = (sentence: string, ...more: string[]) => reply('agent', [{ state: 'request', time: 1_726_000_000_000, descriptions: 'x' },
      { state: 'request', time: 1_726_000_100_000, desc: sentence }, ...more.map((state, index) => ({ state, time: 1_726_000_200_000 + index }))]);
    const waiting = parsePickupMtaaniReply(sent('Release code 4821 has been sent to [private]', 'delivered'), POINT);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup', pickup_code: '4821' });
    expect(waiting.events).toHaveLength(2);
    expect(viewerText(waiting)).not.toContain('4821');
    expect(parsePickupMtaaniReply(sent('Release code 4821 has been sent to [private]', 'warehouse-transit'), POINT)).not.toHaveProperty('pickup_code');
    expect(parsePickupMtaaniReply(sent('Release code has been sent to [private]', 'delivered'), POINT)).not.toHaveProperty('pickup_code');
  });

  it('reads a door-to-door parcel, whose first row gives its time as a date string with its offset', () => {
    const result = parsePickupMtaaniReply(doorstep, DOOR);
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage ?? null])).toEqual([
      ['2024-09-16T08:55:33.863Z', 'Delivered', 'delivered'],
      ['2024-09-16T06:07:08.859Z', 'Out for delivery', 'out_for_delivery'],
      ['2024-09-14T13:55:52.408Z', 'At sorting hub', 'in_transit'],
      ['2024-09-14T09:29:56.113Z', 'In transit', 'in_transit'],
      ['2024-09-14T09:29:55.029Z', 'Order received', 'accepted'],
      ['2024-09-14T05:48:37.889Z', 'Delivery paid', null],
      ['2024-09-14T08:47:59+03:00', 'Order submitted', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', last_status_text: 'Delivered', sender_name: 'Example Shop', receiver_address: 'Example Estate' });
    expect(viewerText(result)).not.toContain('Example Estate');
    expect(result).not.toHaveProperty('pickup_point');
  });

  it('words a state by the service, keeps an unknown state as its code without a stage, and drops repeats', () => {
    expect(['point', 'courier', 'door'].map((service) => pickupMtaaniState('delivered', service as 'point')?.wording))
      .toEqual(['Ready for collection', 'Handed to courier', 'Delivered']);
    expect(pickupMtaaniState('return_request', 'door')).toEqual({ wording: 'Return requested' });
    expect(pickupMtaaniState('example', 'door')).toBeUndefined();
    const result = parsePickupMtaaniReply(reply('errand', [{ state: 'request', time: 1_726_000_000_000 },
      { state: 'delivered', time: 1_726_000_100_000, descriptions: 'x' }, { state: 'delivered', time: 1_726_000_100_000, desc: 'x' },
      { state: 'example-state', time: '2024-09-10T00:00:00+03:00' }, null]), POINT);
    expect(result.events!.map(({ description, stage }) => [description, stage ?? null]))
      .toEqual([['Handed to courier', 'in_transit'], ['Order submitted', 'registered'], ['example-state', null]]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(parsePickupMtaaniReply(reply('agent', [{ state: 'example-state', time: 1_726_000_000_000 }]), POINT))
      .toMatchObject({ status: 'unknown', last_status_text: 'example-state' });
  });

  it('reads the way back as an exception until the seller collects the parcel', () => {
    const back = (...states: string[]) => parsePickupMtaaniReply(reply('agent', states.map((state, index) => ({ state, time: 1_726_000_000_000 + index * 60_000 }))), POINT);
    const waiting = back('return_request', 'return_transit', 'return_delivered');
    expect(waiting).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Return ready for collection' });
    expect(waiting.events!.map((event) => [event.stage, event.return_state]))
      .toEqual([['exception', 'under_way'], ['exception', 'under_way'], [undefined, undefined]]);
    expect(back('return_transit', 'return_delivered', 'return_collected')).toMatchObject({ status: 'exception', current_stage: 'returned' });
  });

  it('reads replies without rows, times or details as schema errors, and an unsuccessful one as inconclusive', () => {
    expect(() => parsePickupMtaaniReply(JSON.stringify({ success: false }), POINT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', '[]', '{}', reply('agent', []), reply('agent', {}),
      reply('agent', [{ state: 'request', time: 'soon' }]), reply('agent', [{ state: 'request', time: 10 }]), reply('agent', [{ time: 1_726_000_000_000 }]),
      reply('agent', [{ state: 'request', time: 'Sat Foo 14 2024 08:47:59 GMT+0300' }]),
      reply('agent', [{ state: 'request', time: 1_726_000_000_000, desc: 'Release code 0000 has been sent to [private]' }]),
      reply('agent', Array.from({ length: 201 }, () => ({ state: 'request', time: 1_726_000_000_000 })))]) {
      expect(() => parsePickupMtaaniReply(body, POINT), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads only a reply that names the code asked, by its receipt or tracking code', () => {
    const rows = [{ state: 'request', time: 1_726_000_000_000 }];
    expect(parsePickupMtaaniReply(reply('agent', rows, { trackId: null, receipt_no: '12345' }), '12345')).toMatchObject({ status: 'pending' });
    expect(parsePickupMtaaniReply(reply('agent', rows), POINT.toUpperCase())).toMatchObject({ status: 'pending' });
    for (const more of [{ trackId: DOOR }, { trackId: null }, { trackId: 12345 }]) {
      expect(() => parsePickupMtaaniReply(reply('agent', rows, more), POINT), JSON.stringify(more)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('keeps a code as typed, trimmed: its letters keep their case', () => {
    expect(normalizePickupMtaaniNumber(` ${POINT} `)).toBe(POINT);
    expect(normalizePickupMtaaniNumber('123456')).toBe('123456');
    for (const other of ['PUM', 'PUM-AGN-STR-CjaQ', `${POINT} ${DOOR}`, '-PUM-1', `PUM-${'1'.repeat(60)}`]) {
      expect(() => normalizePickupMtaaniNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('asks the code its tracking link names, with the case the tracking number loses, else the number with its hyphens', () => {
    const stored = POINT.toUpperCase().replace(/-/g, '');
    expect(pickupMtaaniCode(stored, link(POINT, '&utm_source=sms'))).toBe(POINT);
    expect(pickupMtaaniCode(stored, `https://new.pickupmtaani.com/track-package/?${POINT}`)).toBe(POINT);
    expect(pickupMtaaniCode(stored)).toBe('PUM-AGN-STR-C0JAQ');
    expect(pickupMtaaniCode(POINT)).toBe(POINT);
    expect(pickupMtaaniCode('123456')).toBe('123456');
    expect(normalizeCarrierInputs('pickup-mtaani', stored, `https://new.pickupmtaani.com/track-package?${POINT}`, ''))
      .toEqual({ trackingUrl: link(POINT), postcode: null, phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('pickup-mtaani', stored, '', '')).toEqual({ trackingUrl: null, postcode: null, phoneDigits: null, houseNumber: null });
    expect(parseTrackingInput(link(POINT))).toMatchObject({ trackingNumber: POINT, carrier: 'pickup-mtaani', trackingUrl: link(POINT) });
    for (const other of [link(DOOR), `http://new.pickupmtaani.com/track-package?package=${POINT}`, `https://pickupmtaani.com/track-package?package=${POINT}`,
      `https://new.pickupmtaani.com/?package=${POINT}`, `${link(POINT)}#top`, `${link(POINT)}&x=1`, `${link(POINT)}&package=${POINT}`,
      `https://new.pickupmtaani.com/track-package?${POINT}&utm_source=sms`, `https://new.pickupmtaani.com/track-package?${POINT}=`,
      'https://new.pickupmtaani.com/track-package?package=PUM-AGN-STR-C0ja', 'https://new.pickupmtaani.com/track-package', 'not a link']) {
      expect(() => pickupMtaaniCode(stored, other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('tells a code in capitals whose last group has letters, which may have had small ones', () => {
    expect(['PUM-AGN-STR-C0JAQ', 'ABC123', POINT, 'PUM-AGN-STR-12345', '123456'].map(pickupMtaaniCaseLost)).toEqual([true, true, false, false, false]);
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('Pickup Mtaani')).toBe('pickup-mtaani');
    expect(detectCarrierMatch(POINT).candidates ?? []).not.toContain('pickup-mtaani');
  });
});

describe('Pickup Mtaani tracker', () => {
  const tracker = (answer: () => Response, number = POINT) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('referer')])
        .toEqual([`https://api.pickupmtaani.com/api/track/${number}`, 'GET', `${PICKUP_MTAANI_PAGE}?package=${number}`]);
      return answer();
    });
    return { fetcher, tracker: new PickupMtaaniTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks for the code as the page does and reads its answers', async () => {
    expect(pickupMtaaniLookup('A/B 1')).toBe('https://api.pickupmtaani.com/api/track/A%2FB%201');
    await expect(tracker(json(agent)).tracker.fetch(POINT)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 404)).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(json('', 410)).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(json(JSON.stringify({ type: 'conflict' }), 409)).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(json(JSON.stringify({ type: 'internal' }), 404)).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'indeterminate' });
    const { fetcher } = tracker(json(doorstep), DOOR);
    await expect(adapter(environment(fetcher)).track({ number: DOOR })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('asks the code of the tracking link, and asks for the link when a code in capitals is not found', async () => {
    const stored = POINT.toUpperCase().replace(/-/g, '');
    const linked = tracker(json(agent));
    await expect(adapter(environment(linked.fetcher)).track({ number: stored, trackingUrl: link(POINT) })).resolves.toMatchObject({ status: 'delivered' });
    const capitals = tracker(json(missing, 404), 'PUM-AGN-STR-C0JAQ');
    await expect(adapter(environment(capitals.fetcher)).track({ number: stored }))
      .rejects.toMatchObject({ kind: 'input_required', field: 'trackingUrl' });
    await expect(tracker(json(missing, 404), 'PUM-AGN-STR-12345').tracker.fetch('PUMAGNSTR12345')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker(json(missing, 404)).tracker.fetch(stored, {}, link(POINT))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(new PickupMtaaniTracker({ fetcher: vi.fn<typeof fetch>() }).fetch(stored, {}, link(DOOR)))
      .rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('reads refusals, limits, bot checks and other statuses as such', async () => {
    await expect(tracker(json('', 429)).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('', 403)).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('<title>Just a moment...</title>')).tracker.fetch(POINT)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('', 502)).tracker.fetch(POINT, { budgetMs: 2_000 })).rejects.toMatchObject({ kind: 'transport' });
  });
});
