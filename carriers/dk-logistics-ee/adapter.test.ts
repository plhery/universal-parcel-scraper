import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDklPage } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const scans = fixture('found-scans.html');
const missing = fixture('not-found.html');
const SAMPLE = 'EE171215597';
const SYNTHETIC = 'EE260000017';
const UNKNOWN = 'EE987654321098';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DK Logistics', () => {
  it("reads DK Logistics' own pickup as a day at its place", () => {
    const result = parseDklPage(found, ` ${SAMPLE.toLowerCase()} `);
    expect(result.events).toEqual([
      { local_time: '2017-12-27', description: 'Pick-up', location: 'Tallinn, Estonia', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Pick-up', last_update: null,
      last_update_local: '2017-12-27', expected_delivery: null });
  });

  it("reads a partner's timed scans newest first at their wall clocks, without the signer as a place", () => {
    const result = parseDklPage(scans, SYNTHETIC);
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-04T11:20:00', undefined, 'Delivered', 'delivered'],
      ['2026-03-04T08:15:00', 'EXAMPLE CITY', 'OUT FOR DELIVERY', 'out_for_delivery'],
      ['2026-03-03T02:56:00', 'KOELN (COLOGNE)', 'LOCATION SCAN', undefined],
      ['2026-03-02T18:01:00', 'TALLINN', 'EXPORT SCAN', 'in_transit'],
      ['2026-03-02', 'Tallinn, Estonia', 'Pick-up', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2026-03-04T11:20:00' });
    expect(JSON.stringify(result.events)).not.toContain('RECIPIENT');
    expect(result.events!.every((event) => !event.time)).toBe(true);
  });

  it('names who took a delivered parcel, its weight and its destination', () => {
    const result = parseDklPage(scans, SYNTHETIC);
    expect(result).toMatchObject({ signed_by: 'A. RECIPIENT', weight_kg: 0.5, destination_country: 'DE' });
    expect(viewerText(result)).not.toContain('RECIPIENT');
    // The delivery's own scan names the signer too.
    expect(parseDklPage(scans.replace(/Delivered to = A\. RECIPIENT/, 'Delivered to = '), SYNTHETIC).signed_by).toBe('A. RECIPIENT');
    const unnamed = scans.replaceAll('A. RECIPIENT', '');
    expect(parseDklPage(unnamed, SYNTHETIC)).not.toHaveProperty('signed_by');
    const returned = scans.replace('Current status = Delivered', 'Current status = Returned to sender').replace('>Delivered</span>', '>Returned to sender</span>');
    expect(parseDklPage(returned, SYNTHETIC)).not.toHaveProperty('signed_by');
    // The live page of an old waybill shows 0.0 kg and no signer.
    const old = parseDklPage(found, SAMPLE);
    expect(old).toMatchObject({ destination_country: 'CZ' });
    expect(old).not.toHaveProperty('weight_kg');
    expect(old).not.toHaveProperty('signed_by');
  });

  it("takes a delivery from the summary's status when the scans stop before it, and keeps one copy of a repeated scan", () => {
    const delivered = scans.replace(/<div class="hawb_history">\n<div class="clear_item"><h2 class="label">Action date : <\/h2><span class="label">2026-03-04 11:20:00[\s\S]*?<div class="clear_item"><\/div><\/div>/, '');
    expect(parseDklPage(delivered, SYNTHETIC)).toMatchObject({ current_stage: 'delivered', current_stage_source: expect.stringMatching(/^wording:/),
      last_status_text: 'OUT FOR DELIVERY' });
    const pending = delivered.replace('Current status = Delivered', 'Current status = In transit');
    expect(parseDklPage(pending, SYNTHETIC)).toMatchObject({ current_stage: 'out_for_delivery' });
    const block = /<div class="hawb_history">\n<div class="clear_item"><h2 class="label">Action date : <\/h2><span class="label">2026-03-03[\s\S]*?<div class="clear_item"><\/div><\/div>/.exec(scans)![0];
    expect(parseDklPage(scans.replace(block, block + block), SYNTHETIC).events).toHaveLength(5);
    const reference = scans.replace('Reference = <br />', `Reference = ${SYNTHETIC}<br />`).replace(`Document Nr. = ${SYNTHETIC}`, 'Document Nr. = 1ZEXAMPLE0000000001');
    expect(parseDklPage(reference, SYNTHETIC).events).toHaveLength(5);
  });

  it('reads the form alone as not found, a summary without scans as no history, and another number as inconclusive', () => {
    expect(() => parseDklPage(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDklPage(missing, 'EE987654321099')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDklPage(found.replace(`Document Nr. = ${SAMPLE}`, 'Document Nr. = EE171215598'), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const bare = found.replace(/<div class="track_history">[\s\S]*?<div class="clear"><\/div>/, '<div class="clear"></div>');
    expect(() => parseDklPage(bare, SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses pages it cannot read', () => {
    const date = (value: string) => found.replace('<span class="label">27 December 2017</span>', `<span class="label">${value}</span>`);
    for (const body of ['<html></html>', found.replace('/lib/track/hawb_post.php', '/login'), date('31 Smarch 2017'), date('31 February 2017'),
      date('2017-12-27 25:10:00'), found.replace('<div class="track_data">', '<div class="track_data_moved">')]) {
      expect(() => parseDklPage(body, SAMPLE), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseDklPage('<html><head><title>Just a moment...</title></head></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('asks the English page for the number, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ee987 654 321 098' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}${UNKNOWN}`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(SAMPLE)).resolves.toMatchObject({ known: true });
    for (const number of ['EE17;1215597', 'ABCDEFGH', 'E1', '-EE171215597']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'transport' });
  });
});
