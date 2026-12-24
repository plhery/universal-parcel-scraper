import { readFileSync } from 'node:fs';
import { Agent } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { decodeText } from '../../core/transport/index.js';
import { adapter, TRITON_LOOKUP, tritonLookupUrl, TritonExpressTracker } from './adapter.js';
import { normalizeTritonNumber, parseTritonPage } from './parser.js';
import { statusMap, tritonNotice, tritonStage } from './status.js';

// The public sample on TrackShip's Triton Express page, and a number the tracker does not hold.
const NUMBER = 'HER00684405';
const UNKNOWN = 'HER00000001';
type Name = 'found' | 'not-found';
const bytes = (name: Name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url));
const page = (name: Name) => decodeText(bytes(name), 'windows-1252');
const response = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, ...init });
const scanRows = (html: string) => [...html.matchAll(/<tr >\s*<td nowrap[\s\S]*?<\/tr>/g)].map((row) => row[0]);

describe('Triton Express numbers', () => {
  it('takes the company’s name and refuses what is no waybill', () => {
    expect(carrierIdFromName('Triton Express')).toBe('triton-express');
    expect(normalizeTritonNumber(` ${NUMBER.slice(0, 3).toLowerCase()}-${NUMBER.slice(3)} `)).toBe(NUMBER);
    for (const number of ['1', 'ABC', 'TRITON', 'A'.repeat(15), '9'.repeat(16), `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x']) {
      expect(() => normalizeTritonNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Triton Express tracking lookup', () => {
  it('asks for the whole waybill as the public form does, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new TritonExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.toLowerCase()} `, { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(tritonLookupUrl(NUMBER));
    expect(tritonLookupUrl(NUMBER)).toBe(`${TRITON_LOOKUP}?waybillNo=${NUMBER}&pUser=PUBLIC&pLevel=P`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    // The host leaves DigiCert's intermediate out: a host's fetcher gets a dispatcher that trusts it.
    expect((init as { dispatcher?: unknown }).dispatcher).toBeInstanceOf(Agent);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'triton-express', step: 'direct', outcome: 'ok' }));
  });

  it('reads the scans newest first on South Africa’s clock, with the service, and who signed for the parcel', () => {
    const result = parseTritonPage(page('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'POD IMAGE AVAILABLE', last_update: '2025-04-25T23:31:00+02:00', expected_delivery: null, service_name: 'EXPRESS ROAD' });
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2025-04-25T23:31:00+02:00', 'JOHANNESBURG', 'POD IMAGE AVAILABLE', undefined],
      ['2025-04-25T16:35:00+02:00', 'JOHANNESBURG', 'POD INFORMATION AVAILABLE', undefined],
      ['2025-04-25T16:35:00+02:00', 'JOHANNESBURG', 'DELIVERED SUCCESFULLY', 'delivered'],
      ['2025-04-25T10:42:00+02:00', 'JOHANNESBURG', 'ON DELIVERY', 'out_for_delivery'],
      ['2025-04-24T11:39:00+02:00', 'JOHANNESBURG', 'ON DELIVERY', 'out_for_delivery'],
      ['2025-04-24T02:36:00+02:00', 'JOHANNESBURG', 'RECEIVED AT DESTINATION BRANCH', 'in_transit'],
      ['2025-04-23T02:33:00+02:00', 'CAPE TOWN', 'DESP. TO DESTINATION BRANCH', 'in_transit'],
      ['2025-04-22T11:18:00+02:00', 'DURBAN', 'DATE COLLECTED', 'accepted'],
    ]);
    // The fixture's summary places, reference and signer are synthetic; the signer alone reaches the result.
    expect(result).toMatchObject({ signed_by: 'EXAMPLE SIGNER', delivered_at: '2025-04-25T16:35:00+02:00' });
    expect(viewerText(result)).not.toContain('EXAMPLE SIGNER');
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE (?:ORIGIN|DEST)|EXAMPLEREF/);
    const proof = /<TR id="" >[\s\S]*?<\/TR>/.exec(page('found'))![0];
    for (const proofs of ['', proof + proof, proof.replace('EXAMPLE SIGNER', '').replace('16:35', '')]) {
      const other = parseTritonPage(page('found').replace(proof, proofs), NUMBER);
      expect(other).not.toHaveProperty('signed_by');
      expect(other).not.toHaveProperty('delivered_at');
    }
    // A waybill not delivered yet names nobody.
    const round = scanRows(page('found')).slice(-3).reduce((html, row) => html.replace(row, ''), page('found'));
    expect(parseTritonPage(round, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(parseTritonPage(round, NUMBER)).not.toHaveProperty('signed_by');
    // Scans out of order, or repeated, come back newest first once.
    const rows = scanRows(page('found'));
    expect(rows).toHaveLength(8);
    const shuffled = page('found').replace(rows[0]!, '').replace(rows[7]!, `${rows[7]}${rows[0]}${rows[0]}`);
    expect(parseTritonPage(shuffled, NUMBER).events!.map(({ description }) => description))
      .toEqual(result.events!.map(({ description }) => description));
  });

  it('leaves an event neither the map nor the wording rules know without a stage, under the stage before it', () => {
    const rows = scanRows(page('found'));
    const held = page('found').replace(rows[5]!, '').replace(rows[6]!, '')
      .replace(rows[7]!, rows[7]!.replace('POD IMAGE AVAILABLE', 'HELD AT BRANCH').replace('20250425', '20250426'));
    const result = parseTritonPage(held, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'HELD AT BRANCH' });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('reads a page for another number as indeterminate, not as the parcel asked', () => {
    expect(() => parseTritonPage(page('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads only the tracker’s own message as not found, anything else as a failure', async () => {
    expect(() => parseTritonPage(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTritonPage('<html>maintenance</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTritonPage(page('found').replace('20250422  ', '20250230  '), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseTritonPage(page('found').replace('>11:18<', '>24:00<'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const empty = scanRows(page('found')).reduce((html, row) => html.replace(row, ''), page('found'));
    expect(() => parseTritonPage(empty, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const lookup = (body: BodyInit, init?: ResponseInit) => new TritonExpressTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(bytes('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(bytes('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Apache Tomcat/6.0.24 - Error report</title></html>', { status: 500 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(bytes('found')));
    await expect(new TritonExpressTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found')));
    await expect(new TritonExpressTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
    const fetcher = vi.fn<typeof fetch>();
    await expect(new TritonExpressTracker({ fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('recognizes by the same lookup, and maps the events it has seen', async () => {
    expect(adapter({ fetcher: vi.fn<typeof fetch>(), recorder: NOOP_RECORDER } as never))
      .toMatchObject({ id: 'triton-express', steps: ['direct', 'retry'], recordsSteps: true });
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(bytes('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    expect(tritonStage(' delivered succesfully ')).toBe('delivered');
    expect(statusMap.stage(null, 'on delivery')).toBe('out_for_delivery');
    expect(statusMap.stage(null, 'pod image available')).toBeUndefined();
    expect(tritonNotice('POD INFORMATION AVAILABLE')).toBe(true);
    expect(tritonNotice('ON DELIVERY')).toBe(false);
  });
});
