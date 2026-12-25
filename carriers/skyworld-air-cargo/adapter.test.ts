import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, normalizeSkyworldNumber, parseSkyworldReply } from './adapter.js';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The home page's example, cited in numbers.json, and a made-up waybill the tracker does not hold.
const SAMPLE = '906-12148802';
const UNKNOWN = '729-12345675';
const departed = fixture('departed.json');
const notFound = fixture('not-found.json');
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const tableOf = (rows: string) => JSON.stringify({ d: `<div class='table-responsive'><table class='table'><thead><tr>${
  ['CheckPoint', 'StationCode', 'StationDate', 'Flight', 'FlightDate', 'Piece', 'Weight', 'Comment'].map(name => `<th scope='col'>${name}</th>`).join('')
}</tr></thead><tbody>${rows}</tbody></table></div>` });
const row = (...cells: string[]) => `<tr>${cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`;

describe('SkyWorld Air Cargo', () => {
  it('takes its names, and an air waybill of any prefix with a valid check digit', () => {
    expect(carrierIdFromName('SkyWorld Air Cargo')).toBe('skyworld-air-cargo');
    expect(normalizeSkyworldNumber(SAMPLE)).toBe('90612148802');
    expect(normalizeSkyworldNumber(' 906 1214 8802 ')).toBe('90612148802');
    expect(normalizeSkyworldNumber('90612148802')).toBe('90612148802');
    expect(() => normalizeSkyworldNumber('906-12148803')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    // The tracker cannot find a waybill typed without its prefix.
    expect(() => normalizeSkyworldNumber('12148802')).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('posts the waybill as the home page writes it over plain HTTP and reads its checkpoints in the table’s order', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(departed));
    const result = await adapter(environment(fetcher)).track({ number: '90612148802' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(LOOKUP).toBe('https://www.skyworldaircargo.com/x.aspx/GetTrackingAWB');
    expect(init).toMatchObject({ method: 'POST', body: '{"awb":"906-12148802"}', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json; charset=utf-8');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Cargo departed', last_update: null, last_update_local: '2013-08-30T17:31:00', expected_delivery: null, weight_kg: 74 });
    expect(result.events).toEqual([
      { local_time: '2013-08-30T17:31:00', description: 'Cargo departed', location: 'MIA', stage: 'in_transit', stage_source: 'carrier_map' },
      { local_time: '2013-08-28T16:52:00', description: 'Booked', location: 'MIA', stage: 'registered', stage_source: 'carrier_map' },
    ]);
  });

  it('reads the service’s out-of-range exception as not found and any other exception as a failing tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(notFound));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseSkyworldReply('{"d":"Server was unable to process request. ---> Timeout expired."}', SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('keeps rows across stations in the table’s order rather than by their wall clocks', () => {
    const body = tableOf(row('Cargo arrived', 'UIO', '9/2/2013 10:40:00 AM', '411', '', '1.00', '80.00', 'ata 02 sep 10:40')
      + row('Cargo departed', 'MIA', '9/2/2013 11:40:00 AM', '411', '', '1.00', '80.00', 'atd 02 sep 11:40'));
    const result = parseSkyworldReply(body, SAMPLE);
    expect(result.events?.map(event => event.location)).toEqual(['UIO', 'MIA']);
    // The Weight column has no unit.
    expect(result).not.toHaveProperty('weight_kg');
    expect(result).toMatchObject({ last_status_text: 'Cargo arrived', last_update_local: '2013-09-02T10:40:00' });
  });

  it('refuses a reply it cannot read and does not read an empty table as the waybill', () => {
    expect(() => parseSkyworldReply(tableOf(''), SAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    expect(() => parseSkyworldReply(tableOf(row('Booked', 'MIA', '28 AUG 2013 16:52', '', '', '', '', '')), SAMPLE))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSkyworldReply('{"d":"<p>Maintenance</p>"}', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSkyworldReply('<html><title>Just a moment</title></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads an error page as an unavailable tracker and retries once when the first lookup fails to reach it', async () => {
    const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Server Error</html>', { status: 500 }));
    await expect(adapter(environment(failing)).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'transport' });
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(json(departed));
    await expect(adapter(environment(flaky)).track({ number: SAMPLE })).resolves.toMatchObject({ status: 'in_transit' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });
});
