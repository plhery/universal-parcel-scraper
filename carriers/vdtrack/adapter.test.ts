import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeVdtrackNumber, parseVdtrack, vdtrackUrl } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const numberOn = (html: string) => /class="tracking-number">(VD\d{12})</.exec(html)![1]!;
const DELIVERED = numberOn(page('delivered'));
const IN_TRANSIT = numberOn(page('in-transit'));
const UNKNOWN = numberOn(page('not-found'));
const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
// The delivered page without its delivery scan, still in the state delivered.
const withoutDeliveryScan = () => page('delivered').replace(/<div class="timeline-event">(?:(?!<div class="timeline-event">)[\s\S])*?near the front door[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/, '');

describe('VDtrack numbers', () => {
  it('takes VD and twelve digits, lists VDtrack first and asks it first, ViaDireta kept as a candidate for Portugal', () => {
    expect(normalizeVdtrackNumber(` ${DELIVERED.toLowerCase()} `)).toBe(DELIVERED);
    for (const other of ['VD12345678901', 'VD1234567890123', 'VX123456789012', 'VDVD123456789012']) {
      expect(() => normalizeVdtrackNumber(other), other).toThrow('VD and twelve digits');
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('vdtrack');
    }
    for (const number of [DELIVERED, IN_TRANSIT]) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: ['vdtrack'] });
      expect(detectCarrierMatch(number).candidates, number).toEqual(['vdtrack', 'viadireta']);
      for (const countryHint of [undefined, 'PT']) {
        expect(recognitionAskedCarriers(number, { countryHint }), `${number} ${countryHint}`).toEqual(['vdtrack', 'viadireta']);
      }
      // ViaDireta serves Portugal alone: a lookup from elsewhere asks VDtrack only.
      for (const countryHint of ['US', 'HN']) expect(recognitionAskedCarriers(number, { countryHint }), `${number} ${countryHint}`).toEqual(['vdtrack']);
    }
  });

  it('reads a link to the tracker page', () => {
    expect(parseTrackingInput(`https://www.vdtrack.com/tracker/${DELIVERED}`)).toMatchObject({ trackingNumber: DELIVERED, carrier: 'vdtrack' });
  });
});

describe('VDtrack tracker page', () => {
  it('reads the scans newest first on their wall clocks, the hand-over by its day, and the address of the delivery', () => {
    const result = parseVdtrack(page('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Package delivered near the front door or porch.', last_update: null, last_update_local: '2026-10-31T12:19:00',
      receiver_address: '1 Example St, Berkeley, CA, 94705-0000' });
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-10-31T12:19:00', '2026-10-31T10:11:00', '2026-10-31T08:47:00',
      '2026-10-31T07:40:00', '2026-10-31T04:35:00', '2026-10-30T22:44:00', '2026-10-30']);
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit',
      'in_transit', 'accepted']);
    expect(result.events!.map((event) => event.location)).toEqual(['1 Example St, Berkeley, CA, 94705-0000', 'San Pablo, US', 'San Pablo, US', 'San Pablo, US',
      'Oakley, CA US', 'Oakley, CA US', 'Buford, United States']);
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('takes the newest scan over a state that lags it, and a delivered state over a scan that does not say so', () => {
    const moving = parseVdtrack(page('in-transit'), IN_TRANSIT);
    expect(moving).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update_local: '2026-04-03T10:30:00' });
    expect(moving.events!.at(-1)).toMatchObject({ local_time: '2026-04-02', location: 'NORTH BRUNSWICK, NJ, United States of America' });
    expect(moving.events![0]!.location).toBe('Avenel, US');
    expect(moving).not.toHaveProperty('receiver_address');

    const handed = parseVdtrack(withoutDeliveryScan(), DELIVERED);
    expect(handed.events).toHaveLength(6);
    expect(handed).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Package is out for delivery.' });
  });

  it('reads the label scan dated month first to the second, by its wording without the time it repeats', () => {
    const labelled = parseVdtrack(page('delivered').replace('Oct 30 2026 12:00 am', '10/29/2026 9:41:07 AM')
      .replace('Package left the shipper facility', 'Shipping label created at 9:41:07 AM'), DELIVERED);
    expect(labelled.events!.at(-1)).toMatchObject({ local_time: '2026-10-29T09:41:07', description: 'Shipping label created at 9:41:07 AM',
      stage: 'registered', stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'vdtrack', providerCode: null, description: 'Shipping label created at 11:02 PM' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
  });

  it('reads a number VDtrack does not know as not found, and only for the number asked', () => {
    expect(() => parseVdtrack(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseVdtrack(page('not-found').replaceAll(UNKNOWN, IN_TRANSIT), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseVdtrack(page('delivered'), IN_TRANSIT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseVdtrack(page('delivered').replace('progress-bar delivered', 'progress-bar not-found'), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('fails on a block page, a changed page or an unreadable scan instead of reading them as answers', () => {
    expect(() => parseVdtrack('<html><head><title>Just a moment...</title></head></html>', DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const changed of [page('delivered').replace('shipment-card', 'other-card'), page('delivered').replace('progress-bar delivered', 'progress-bar'),
      page('delivered').replace('Oct 31 2026 12:19 pm', 'Oct 32 2026 12:19 pm'), page('delivered').replace('Oct 31 2026 12:19 pm', '31/10/2026 12:19'),
      page('delivered').replace('Oct 31 2026 12:19 pm', '31/10/2026 12:19:00 PM'),
      page('delivered').replace('Package delivered near the front door or porch.', ' ')]) {
      expect(() => parseVdtrack(changed, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('VDtrack tracking adapter', () => {
  it('asks the tracker page for the whole number and asks recognition the same way', async () => {
    const fetcher = replying(() => html(page('delivered')));
    await expect(carrier(fetcher).track({ number: DELIVERED.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(vdtrackUrl(DELIVERED));
    expect(vdtrackUrl(DELIVERED)).toBe(`https://www.vdtrack.com/tracker/${DELIVERED}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'vdtrack', recordsSteps: true, steps: ['direct', 'retry'], recognize: expect.any(Function) });
    await expect(carrier(fetcher).recognize!(DELIVERED, {})).resolves.toMatchObject({ known: true });
    await expect(carrier(replying(() => html(page('not-found')))).recognize!(UNKNOWN, {})).resolves.toEqual({ known: false });
  });

  it('keeps refusals, limits and moved routes apart from a missing parcel', async () => {
    await expect(carrier(replying(() => html('<h1>Forbidden</h1>', 403))).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(replying(() => html('', 200, { 'cf-mitigated': 'challenge' }))).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(replying(() => html('', 429, { 'Retry-After': '30' }))).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(replying(() => html('', 302, { Location: '/' }))).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(replying(() => html('<h1>Not Found</h1>', 404))).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('maps every state and wording seen, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry ? entry.code ?? null : null;
      expect(statusMap.stage(code, code ? '' : normalizeStatusWording(entry.wording!)), code ?? entry.wording).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'vdtrack', providerCode: null, description: 'Package left the shipper facility' })).toEqual({ kind: 'mapped', stage: 'accepted' });
  });
});
