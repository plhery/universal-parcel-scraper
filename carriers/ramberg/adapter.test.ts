import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseRambergReply, rambergQuery } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ramberg', () => {
  it('reads the scans newest first at their wall clocks, once each, and a dated delivery receipt as the delivery', () => {
    const result = parseRambergReply(found, ' test0000000001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-14T11:02:00', 'Levert', undefined],
      ['2026-03-14', 'Lastet for utkjøring', undefined],
      ['2026-03-13T06:15:00', 'Ankommet terminal Langhus', undefined],
      ['2026-03-12T13:47:00', 'Hentet hos avsender', undefined],
      ['2026-03-11T16:00:00', 'Sending registrert', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-03-14T11:02:00', expected_delivery: null });
    expect(result).toMatchObject({ sender_name: 'Example Sender AS', receiver_name: 'Example Recipient AS', receiver_address: 'Examplegata 2\n0001 EXAMPLE',
      signed_by: 'EXAMPLE SIGNATORY' });
    expect(viewerText(result)).not.toMatch(/Recipient|Examplegata|0001|SIGNATORY/);
    expect(JSON.stringify(result)).not.toMatch(/Examplevegen|EXAMPLE-REF|example\.com|000001/);
  });

  it('reads the expected delivery before a receipt, and stages the scans by the shared rules', () => {
    const open = parseRambergReply(withReply({ kvittert: '', kvDato: '', kvTid: '', etaDt: '2026-03-16',
      trackTraceEvents: [{ dato: '2026-03-13', tid: '06:15:30', tekst: 'Shipment in transit' }] }), 'TEST0000000001');
    expect(open).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      expected_delivery: '2026-03-16', last_update_local: '2026-03-13T06:15:30' });
    expect(open).not.toHaveProperty('signed_by');
    const unstaged = parseRambergReply(withReply({ kvDato: '', etaDt: '', trackTraceEvents: reply.trackTraceEvents.slice(0, 2) }), 'TEST0000000001');
    expect(unstaged).toMatchObject({ status: 'unknown', expected_delivery: null });
    expect(unstaged).not.toHaveProperty('current_stage');
  });

  it('reads the tracker’s error for an unknown waybill or parcel as not found, another error or number as inconclusive, no scans as no history', () => {
    expect(() => parseRambergReply(missing, '99000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRambergReply(fixture('not-found-kolli.json'), '370999999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRambergReply(fixture('not-found-kolli.json'), '00370999999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRambergReply(missing, '99000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseRambergReply(withReply({ errMsg: 'Tjenesten er utilgjengelig' }), 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseRambergReply(withReply({ trackTraceEvents: [] }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', 'null', '[]', withReply({ errMsg: null }), withReply({ trackTraceEvents: {} }), withReply({ trackTraceEvents: ['x'] }),
      withReply({ trackTraceEvents: [{ dato: '14/03/2026', tid: '', tekst: 'Levert' }] }), withReply({ trackTraceEvents: [{ dato: '30.02.2026', tid: '', tekst: 'Levert' }] }),
      withReply({ trackTraceEvents: [{ dato: '14.03.2026', tid: '24:10', tekst: 'Levert' }] })]) {
      expect(() => parseRambergReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts a waybill number or an SSCC in its own field of the form, and treats another answer as an unavailable tracker', async () => {
    expect(rambergQuery('9900 0001')).toEqual({ field: 'sendnummer', number: '99000001' });
    expect(rambergQuery('370999999999999999')).toEqual({ field: 'kollinummer', number: '370999999999999999' });
    expect(rambergQuery('00370999999999999999')).toEqual({ field: 'kollinummer', number: '00370999999999999999' });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '99000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('99000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ sendnummer: '99000001', kollinummer: '' });
    const parcels = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture('not-found-kolli.json'), { status: 200 }));
    await expect(adapter(environment(parcels)).track({ number: '370999999999999999' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(Object.fromEntries(new URLSearchParams(String(parcels.mock.calls[0]![1]!.body)))).toEqual({ sendnummer: '', kollinummer: '370999999999999999' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['9900/0001', 'ABCDEFGH', '123', `1${'0'.repeat(40)}`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '99000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const [body, status] of [['<!DOCTYPE html><html><title>Ramberg</title></html>', 200], ['', 404], ['', 403], ['', 302]] as const) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      await expect(adapter(environment(moved)).track({ number: '99000001' }), `${status}`).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
