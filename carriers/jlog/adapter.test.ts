import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, jlogTrackingUrl } from './adapter.js';
import { normalizeJlogNumber, parseJlog } from './parser.js';
import { jlogStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// JLog's own input examples; the not-found page's reference is invented.
const NUMBER = 'UAFQRMZKB';
const WAITING = '870450257844';
const UNKNOWN = 'ZZQXWQZKB';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const delivered = () => text('delivered.html');
const waiting = () => text('awaiting-collection.html');
const missing = () => text('not-found.html');

describe('JLog references', () => {
  it('takes four to 32 letters and digits, upper-cased', () => {
    expect(normalizeJlogNumber(' uafq rmzkb ')).toBe(NUMBER);
    expect(normalizeJlogNumber(WAITING)).toBe(WAITING);
    for (const other of ['UAF', 'A'.repeat(33), 'UAFQ/RMZKB', '']) {
      expect(() => normalizeJlogNumber(other), other).toThrow('letters and digits');
    }
  });

  it('refuses another shape before asking', async () => {
    const fetcher = replying(() => html(delivered()));
    await expect(carrier(fetcher).track({ number: 'UAF' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('JLog tracking', () => {
  it('asks the tracking page for the one reference', async () => {
    const fetcher = replying(() => html(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://jlog.co.za/tracking/${NUMBER}/`);
    expect(jlogTrackingUrl(NUMBER)).toBe(fetcher.mock.calls[0]![0]);
  });

  it('reads the history newest first with the offsets and places the page states', async () => {
    const result = parseJlog(delivered(), NUMBER);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered — Recipient details entered and POD file(s) captured',
      last_update: '2026-06-01T13:30:44+02:00', expected_delivery: null, timezone: 'Africa/Johannesburg',
      events: [
        { time: '2026-06-01T13:30:44+02:00', description: 'Delivered — Recipient details entered and POD file(s) captured', location: 'WIT', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2026-06-01T09:03:12+02:00', description: 'Out for delivery — Onboard', location: 'WIT', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { time: '2026-06-01T07:54:27+02:00', description: 'At WIT hub', location: 'WIT', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-05-28T12:10:42+02:00', description: 'At CPT hub', location: 'Cape Town', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-05-28T08:39:05+02:00', description: 'Collected — Pickup', location: 'Cape Town', stage: 'accepted', stage_source: 'carrier_map' },
        { time: '2026-05-27T14:17:11+02:00', description: 'Collection assigned', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    await expect(carrier(replying(() => html(delivered()))).track({ number: NUMBER })).resolves.toEqual(result);
  });

  it('reads a shipment awaiting collection as registered without events, with the receiver the page names', async () => {
    const result = parseJlog(waiting(), WAITING);
    expect(result).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: 'Awaiting collection',
      last_update: null, expected_delivery: null, timezone: 'Africa/Johannesburg', summary_only: true, events: [],
      receiver_name: 'Sample R.', receiver_address: 'LONDON, GB', destination_country: 'GB',
    });
    expect(viewerText(result)).not.toMatch(/Sample R|LONDON/);
    // The sender's town is no part of the result.
    expect(JSON.stringify(result)).not.toContain('CAPE TOWN');
  });

  it('keeps a milestone with another step, stages another wording by the shared rules or not at all, and orders by the clock', () => {
    const page = delivered()
      .replace('"accessCode":"Out for delivery — Onboard"', '"accessCode":"Out for delivery — Synthetic step"')
      .replace('<div class="jl-event-desc">Out for delivery — Onboard</div>', '<div class="jl-event-desc">Out for delivery — Synthetic step</div>')
      .replaceAll('At CPT hub', 'Synthetic note')
      .replace('"availableFrom":"2026-05-28 08:39:05+02:00"', '"availableFrom":"2026-05-28 12:10:42+02:00"');
    const result = parseJlog(page, NUMBER);
    expect(result.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Delivered — Recipient details entered and POD file(s) captured', 'delivered', 'carrier_map'],
      ['Out for delivery — Synthetic step', 'out_for_delivery', 'carrier_map'],
      ['At WIT hub', 'in_transit', 'carrier_map'],
      ['Synthetic note', undefined, undefined],
      ['Collected — Pickup', 'accepted', 'carrier_map'],
      ['Collection assigned', 'registered', 'carrier_map'],
    ]);
    expect(jlogStage('At JNB hub')).toBeNull();
  });

  it('reads the error card for the reference asked as not found', async () => {
    const fetcher = replying(() => html(missing(), { status: 404 }));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseJlog(missing(), UNKNOWN, 404)).toThrow(NotFoundError);
  });

  it('keeps a moved route, a firewall page, a rate limit and an outage apart from a missing shipment', async () => {
    const cases: [Response, string][] = [
      [html('', { status: 301, headers: { Location: `https://jlog.co.za/tracking/${NUMBER}` } }), 'transport'],
      [html('<html><head><title>Page not found | JLog</title></head><body></body></html>', { status: 404 }), 'transport'],
      [html('<html><title>Access Denied</title></html>', { status: 403 }), 'challenge'],
      [html('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [html('', { status: 500 }), 'indeterminate'],
      [html('', { status: 503 }), 'maintenance'],
      [html('<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>'), 'challenge'],
      [html('<html><body><h2>Database Error</h2></body></html>'), 'schema'],
      [html(''), 'schema'],
      // The page states another reference than the one asked.
      [html(missing(), { status: 404 }), 'indeterminate'],
      [html(delivered(), { status: 404 }), 'schema'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('leaves another reference and a changed page open or failed, never found', () => {
    expect(() => parseJlog(delivered().replace(`"trackingNumber":"${NUMBER}"`, '"trackingNumber":"UAFQRMZKC"'), NUMBER)).toThrow('another reference');
    expect(() => parseJlog(delivered().replace(`<span class="jl-waybill">${NUMBER}</span>`, '<span class="jl-waybill">UAFQRMZKC</span>'), NUMBER)).toThrow('another reference');
    expect(() => parseJlog(delivered().replace(`"trackingNumber":"${NUMBER}"`, '"trackingNumber":""'), NUMBER)).toThrow('without the reference asked');
    expect(() => parseJlog(delivered().replace('"@type":"ParcelDelivery",', '"@type":"ParcelDelivery",,'), NUMBER)).toThrow('invalid structured data');
    // The journey must list the structured data's events, wording for wording.
    expect(() => parseJlog(delivered().replace('<div class="jl-event-desc">At CPT hub</div>', '<div class="jl-event-desc">At JNB hub</div>'), NUMBER)).toThrow('does not match');
    expect(() => parseJlog(delivered().replace(/<div class="jl-event">[\s\S]*?<div class="jl-event-date">27 May<\/div>\s*<\/div>/, ''), NUMBER)).toThrow('does not match');
    expect(() => parseJlog(delivered().replace('section class="jl-card jl-journey"', 'section class="jl-card"'), NUMBER)).toThrow('without its journey');
    expect(() => parseJlog(delivered().replace('"availableFrom":"2026-05-27 14:17:11+02:00"', '"availableFrom":"2026-05-27 14:17:11"'), NUMBER)).toThrow('invalid event');
    expect(() => parseJlog(delivered().replace('"availableFrom":"2026-05-27 14:17:11+02:00"', '"availableFrom":"2026-02-30 14:17:11+02:00"'), NUMBER)).toThrow('invalid event');
    expect(() => parseJlog(delivered().replace('"accessCode":"Collection assigned"', '"accessCode":""'), NUMBER)).toThrow('invalid event');
    expect(() => parseJlog(waiting().replace('Awaiting collection', 'Synthetic notice'), WAITING)).toThrow('without events');
    expect(() => parseJlog(missing().replace('No shipment found', 'Synthetic heading'), UNKNOWN, 404)).toThrow('moved');
  });
});

describe('JLog status map', () => {
  it('stages every wording it lists, and the app reads it', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
      expect(jlogStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'jlog', providerCode: null, description: 'Delivered — Synthetic step' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'jlog', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
