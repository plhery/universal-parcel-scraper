import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, easytrackKey, LOOKUP } from './adapter.js';
import { parseZieglerReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const shipment = reply.tabEnvoi;
const NUMBER = '00000000001TEST0001';
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, tabEnvoi: { ...shipment, ...fields } });
const withScans = (...scans: Record<string, unknown>[]) => withShipment({ tabTracking: scans });
const scan = (fields: Record<string, unknown>) => ({ dateEvt: '05/03/2026 11:42', codeSitu: '', codeJust: '', descr: 'In transit', comment: '', lit: '', linkExt: '', ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ziegler', () => {
  it('reads the scans newest first at their wall clocks, once each, staged by their codes and wording, and leaves out the parties', () => {
    const result = parseZieglerReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ local_time, provider_code, description, stage, stage_source }) => [local_time, provider_code, description, stage, stage_source])).toEqual([
      ['2026-03-05T11:42:00', 'LIV/CFM', 'Delivered', 'delivered', 'carrier_map'],
      ['2026-03-05T07:15:00', 'MLV/CFM', 'Out for delivery', 'out_for_delivery', 'carrier_map'],
      ['2026-03-04T22:05:00', 'AAR/CFM', 'Arrived at the delivery agency', 'in_transit', 'wording:language'],
      ['2026-03-03T18:30:00', 'EXP/CFM', 'Shipment dispatched', 'in_transit', 'carrier_map'],
      ['2026-03-03T15:10:00', 'PCH/CFM', 'Shipment taken over', 'accepted', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-05T11:42:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(viewerText(result)).not.toMatch(/EXAMPLE|00000000001|\+00/);
  });

  it('keeps the weight, and the signatory once the shipment is delivered', () => {
    expect(parseZieglerReply(found, NUMBER)).toMatchObject({ weight_kg: 120, signed_by: 'EXAMPLE SIGNATORY' });
    expect(parseZieglerReply(withShipment({ poidsTotal: '12,5' }), NUMBER).weight_kg).toBe(12.5);
    const moving = parseZieglerReply(withShipment({ poidsTotal: '', tabTracking: [scan({})] }), NUMBER);
    expect(moving).not.toHaveProperty('weight_kg');
    expect(moving).not.toHaveProperty('signed_by');
  });

  it('reads the estimate before the delivery, a cancelled shipment, the solution codes and the time layouts', () => {
    const outForDelivery = parseZieglerReply(withScans(...shipment.tabTracking.slice(1)), NUMBER);
    expect(outForDelivery).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', expected_delivery: '2026-03-05' });
    const cancelled = parseZieglerReply(withShipment({ eventCancel: 'Shipment cancelled', tabTracking: shipment.tabTracking.slice(3) }), NUMBER);
    expect(cancelled).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', expected_delivery: null });
    expect(parseZieglerReply(withScans(scan({ codeSitu: 'SOL', codeJust: 'REI', descr: 'Returned' })), NUMBER))
      .toMatchObject({ current_stage: 'returned', expected_delivery: null, events: [{ provider_code: 'SOL/REI', stage: 'returned' }] });
    expect(parseZieglerReply(withScans(scan({ codeSitu: 'sol', codeJust: 'xyz', descr: 'Instructions received' })), NUMBER).events![0])
      .toMatchObject({ provider_code: 'SOL/XYZ' });
    const clocks = ['05/03/2026 à 11h42', '05.03.2026 11:42:09', '05/03/26 11:42', '2026-03-05 11:42:00', '05/03/2026<br />11:42', '5/3/2026'];
    expect(clocks.map((dateEvt) => parseZieglerReply(withScans(scan({ dateEvt })), NUMBER).events![0]!.local_time))
      .toEqual(['2026-03-05T11:42:00', '2026-03-05T11:42:09', '2026-03-05T11:42:00', '2026-03-05T11:42:00', '2026-03-05T11:42:00', '2026-03-05']);
    expect(parseZieglerReply(withScans(scan({ dateEvt: '2026-03-05T11:42:00+01:00' })), NUMBER)).toMatchObject({ last_update: '2026-03-05T10:42:00.000Z' });
    expect(parseZieglerReply(withShipment({ tabTracking: [scan({})], dateArrPrev: 'soon' }), NUMBER)).toMatchObject({ expected_delivery: null });
  });

  it('reads NOT-FOUND as not found, a shipment without scans as no history, and a failure, a sign-in or a block as no answer', () => {
    expect(() => parseZieglerReply(missing, '0000000000000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseZieglerReply(withScans(), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseZieglerReply(withScans(scan({ descr: '' })), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseZieglerReply('{"statut":"ERROR"}', NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseZieglerReply('{"statut":"BDD-ERROR","tabEnvoi":[]}', NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseZieglerReply('{"statut":"NO-CONNECT"}', NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseZieglerReply('<html><body>Connection to the database is not possible. #PHPBDD</body></html>', NUMBER))
      .toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseZieglerReply('ERR-KEY', NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseZieglerReply('<html><iframe src="/_Incapsula_Resource?SWUDNSAI=31"></iframe>Request unsuccessful. Incapsula incident ID: 0-0</html>', NUMBER))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '', '[]', '{"statut":"MAYBE","tabEnvoi":[]}', '{"statut":"OK","tabEnvoi":[]}', withShipment({ tabTracking: {} }),
      withScans('x' as never), withScans(scan({ dateEvt: 'yesterday' })), withScans(scan({ dateEvt: '31/02/2026 10:00' })),
      withScans(scan({ dateEvt: '05/03/2026 25:00' })), withScans(scan({ dateEvt: '' }))]) {
      expect(() => parseZieglerReply(body, NUMBER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('computes the day key from the date in Paris, as the details page checks it', async () => {
    // 23:30 UTC on 2 December is already 3 December in Paris.
    await expect(easytrackKey(new Date('2026-12-02T23:30:00Z'))).resolves.toBe('a789490144f41e5e4dbecbc2061bfcd1e4741ff73530ee9117d58df1d345d326');
    await expect(easytrackKey(new Date('2026-12-03T12:00:00Z'))).resolves.toBe('a789490144f41e5e4dbecbc2061bfcd1e4741ff73530ee9117d58df1d345d326');
  });

  it('posts the number with the day key and no postcode as the details page does, and reads HTTP answers apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '0000000000 000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('0000000000000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    const form = Object.fromEntries(new URLSearchParams(String(init!.body)));
    expect(form).toEqual({ 'easy-ku': '0000000000000000001', 'easy-cd': expect.stringMatching(/^[0-9a-f]{64}$/), 'easy-lg': 'en', 'easy-mzc': '' });
    expect([await easytrackKey(new Date(Date.now() - 60_000)), await easytrackKey()]).toContain(form['easy-cd']);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['4579101439', '45791014393230917251', 'ABCDEFGHIJK12345678', '45791014393-2309172']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html><script src="/_Incapsula_Resource?x=1"></script></html>', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/easytrack/' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
