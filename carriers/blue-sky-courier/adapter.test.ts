import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, blueSkyTrackerUrl } from './adapter.js';
import { normalizeBlueSkyNumber, parseBlueSky } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// No Blue Sky Courier docket is public: the found page is invented in the layout the tracker answers.
const DOCKET = '90000001';
const UNKNOWN = 'ZZ97468251';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const FOUND = fixture('in-transit-synthetic');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const withRow = (day: string, wording: string) => FOUND.replace('<div style=\'border-style: groove;\'>',
  `<div style='border-style: groove;'><div><p> ${day}&nbsp; &nbsp;&nbsp; ${wording} <samp style='float:right'></samp></p> `);

describe('Blue Sky Courier numbers', () => {
  it('takes a docket number', () => {
    expect(normalizeBlueSkyNumber(` ${DOCKET} `)).toBe(DOCKET);
    for (const other of ['', '12', 'ABCDEF', '1234!', '1'.repeat(21)]) {
      expect(() => normalizeBlueSkyNumber(other), other).toThrow('Blue Sky Courier docket number');
    }
  });
});

describe('Blue Sky Courier tracking adapter', () => {
  it('asks the tracker page for the docket', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(FOUND));
    await expect(carrier(fetcher).track({ number: DOCKET })).resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(blueSkyTrackerUrl(DOCKET));
    expect(String(url)).toBe('https://authorcodesoftware.in/bluesky/mastertracking.aspx?AWB=90000001');
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'blue-sky-courier', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the live answer for an unknown docket as not found, for that docket only', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseBlueSky(fixture('not-found'), DOCKET)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps refusals, challenge pages, redirects and other pages apart from a missing docket', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: DOCKET }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => html('', { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => html('<title>Runtime Error</title>', { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('<html><title>Just a moment...</title></html>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<html><body>Server Error in \'/\' Application.</body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://authorcodesoftware.in/' } }))).toMatchObject({ kind: 'transport' });
  });
});

describe('Blue Sky Courier pages', () => {
  it('reads the rows newest first on their day, with the booking and the city each names', () => {
    expect(parseBlueSky(FOUND, DOCKET)).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', provider_code: 'FORWARDED TO',
      last_status_text: 'Forwarded To Wardha', last_update: null, last_update_local: '2026-03-06', expected_delivery: null,
      events: [
        { local_time: '2026-03-06', description: 'Forwarded To Wardha', provider_code: 'FORWARDED TO', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-05', description: 'SHIPMENT Received IN NAGPUR', provider_code: 'SHIPMENT RECEIVED IN', location: 'NAGPUR', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-04', description: 'SHIPMENT Received IN AMRAVATI', provider_code: 'SHIPMENT RECEIVED IN', location: 'AMRAVATI', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-04', description: 'Forwarded To Amravati', provider_code: 'FORWARDED TO', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-03', description: 'SHIPMENT Received IN PUNE', provider_code: 'SHIPMENT RECEIVED IN', location: 'PUNE', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-03', description: 'SHIPMENT BOOKED IN PUNE', provider_code: 'SHIPMENT BOOKED IN', location: 'PUNE', stage: 'accepted', stage_source: 'carrier_map' },
      ],
    });
  });

  it('stages an unseen wording by the shared wording rules', () => {
    const result = parseBlueSky(withRow('07/Mar/2026', 'SHIPMENT DELIVERED'), DOCKET);
    expect(result).toMatchObject({ current_stage: 'delivered', status: 'delivered', last_update_local: '2026-03-07' });
    expect(result.events![0]).not.toHaveProperty('provider_code');
  });

  it('refuses another docket’s page and rows it cannot read', () => {
    expect(() => parseBlueSky(FOUND, '90000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBlueSky(withRow('07/Xyz/2026', 'Forwarded To Pune'), DOCKET)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBlueSky(FOUND.replace('<p> 06/Mar/2026', '<p> 2026-03-06'), DOCKET)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('declares every row wording it reads', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'blue-sky-courier', providerCode: entry.code, description: entry.wording }))
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});
