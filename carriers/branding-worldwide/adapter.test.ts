import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, parseBrandingWorldwidePage } from './adapter.js';

// Made-up booking references; the found entry and its scans are synthetic, in the layout the page's script reads.
const NUMBER = 'BWW0000000001';
const OTHER = 'BWW0000000002';
const encode = (rows: unknown) => btoa(encodeURIComponent(JSON.stringify(rows)));
const page = (entries: unknown[]) => `<html><body><script>\n    var resArray = ${JSON.stringify(entries)}; \n    layui.use([]);\n</script></body></html>`;
const SCANS = [
  { datetime: '2026-11-28 09:15:00', status: 'Shipment picked up', location: 'Shenzhen' },
  { datetime: '2026-12-02 14:40:00', status: 'Delivered', location: 'Sydney' },
  { datetime: '2026-11-30 22:05:00', status: 'Arrived at facility', location: 'Sydney' },
  { datetime: '2026-11-30 22:05:00', status: 'Arrived at facility', location: 'Sydney' },
];
const FOUND = page([
  { msg: '0', selfnumber: OTHER },
  { msg: '1', selfnumber: NUMBER, othernumber: 'REF-1', destination: 'Sydney', trackInfo: encode(SCANS) },
]);
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Branding Worldwide', () => {
  it('reads the number’s entry of the page’s results, newest scan first on its wall clock', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`https://brandingworldwide.com.au/track.html?key=${NUMBER}`]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-12-02T14:40:00' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-12-02T14:40:00', 'Delivered', 'Sydney'],
      ['2026-11-30T22:05:00', 'Arrived at facility', 'Sydney'],
      ['2026-11-28T09:15:00', 'Shipment picked up', 'Shenzhen'],
    ]);
    expect(JSON.stringify(result)).not.toContain('REF-1');
  });

  it('keeps a scan time that states its offset as an instant', () => {
    const result = parseBrandingWorldwidePage(page([{ msg: '1', selfnumber: NUMBER,
      trackInfo: encode([{ datetime: '2026-12-02T14:40:00+11:00', status: 'In transit', location: '' }]) }]), NUMBER);
    expect(result.events![0]).toMatchObject({ time: '2026-12-02T14:40:00+11:00', description: 'In transit' });
    expect(result.events![0]).not.toHaveProperty('local_time');
    expect(result.last_update).toBe('2026-12-02T14:40:00+11:00');
  });

  it('reads the entry the firm does not hold as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(page([{ msg: '0', selfnumber: NUMBER }])));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('never reads a changed or refused page as not found', () => {
    for (const body of [
      '<html><body>maintenance</body></html>',
      page([{ msg: '0', selfnumber: OTHER }]),
      page([{ msg: '-1' }]),
      page([{ msg: '2', selfnumber: NUMBER }]),
      page([{ msg: '1', selfnumber: NUMBER, trackInfo: '%%%' }]),
      page([{ msg: '1', selfnumber: NUMBER, trackInfo: encode([{ datetime: 'yesterday', status: 'In transit' }]) }]),
      page([{ msg: '1', selfnumber: NUMBER, trackInfo: encode([{ datetime: '2026-02-30 10:00:00', status: 'In transit' }]) }]),
    ]) {
      expect(() => parseBrandingWorldwidePage(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseBrandingWorldwidePage('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseBrandingWorldwidePage(page([{ msg: '1', selfnumber: NUMBER, trackInfo: encode([]) }]), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads an HTTP error as the page being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html('error', 502));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the page cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCD', 'BWWTEST', `${NUMBER},${OTHER}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
