import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { adapter, GCX_TRACKER } from './adapter.js';
import { normalizeGcxNumber, parseGcxTracking, searchForm } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('GCX numbers', () => {
  it('drops the brand recipients write in front and keeps the number as the tracker finds it', () => {
    expect(normalizeGcxNumber('SN8094856')).toBe('SN8094856');
    expect(normalizeGcxNumber(' sn 8094856 ')).toBe('SN8094856');
    expect(normalizeGcxNumber('GCX-SN6629790')).toBe('SN6629790');
    expect(normalizeGcxNumber('gcx sn6629790')).toBe('SN6629790');
    for (const raw of ['SN12', 'GCX', 'SNABCDEFG', 'SN8094856<script>']) {
      expect(() => normalizeGcxNumber(raw), raw).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('GCX tracker', () => {
  it('posts the number back with the form state and its button, and reads the history', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(html(fixture('form.html')))
      .mockResolvedValueOnce(html(fixture('delivered.html')));
    const result = await tracker(fetcher).track({ number: 'SN8094856' });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]![0])).toBe(GCX_TRACKER);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(GCX_TRACKER);
    expect(init?.method).toBe('POST');
    const body = new URLSearchParams(String(init?.body));
    expect(Object.fromEntries(body)).toEqual({
      __VIEWSTATE: 'state-for-the-gcx-tests', __VIEWSTATEGENERATOR: '9851B275', __EVENTVALIDATION: 'validation-for-the-gcx-tests',
      tbHAWB_NUM: 'SN8094856', BtnTrack: 'TRACK / עקוב',
    });
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered to Recipient', last_update: null,
      last_update_local: '2026-08-20T09:31:00',
    });
    expect(result.events).toHaveLength(7);
    expect(result.events!.at(-1)).toEqual({
      local_time: '2026-08-08T16:13:18', description: 'In transit to Israel', stage: 'in_transit', stage_source: 'carrier_map',
    });
    expect(result.events!.map(event => event.stage)).toEqual([
      'delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
    ]);
    expect(result.events!.some(event => event.time)).toBe(false);
    // The delivery company is YDM, which the catalog lists, and its link is YDM's own status page.
    expect(result).toMatchObject({ delivery_carrier: 'ydm' });
  });

  it('reads a confiscation after a customs hold, past the notice to the recipient', () => {
    const result = parseGcxTracking(fixture('confiscated.html'), 'SN7062052');
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Shipment Confiscated' });
    const notice = result.events!.find(event => event.description === 'Notification sent to recipient');
    expect(notice).toBeDefined();
    expect(notice).not.toHaveProperty('stage');
    expect(result.events!.find(event => event.description === 'Terminal Storage')).toMatchObject({ stage: 'customs' });
  });

  it('names a delivery company the catalog knows, unless its link points to another carrier', () => {
    const named = (name: string, link: string) => parseGcxTracking(fixture('delivered.html')
      .replace('<span id="lbDeliveryCompnyName">YDM</span>', `<span id="lbDeliveryCompnyName">${name}</span>`)
      .replace('>https://status.ydm.co.il/</a>', `>${link}</a>`), 'SN8094856');
    expect(named('Israel Post', 'https://israelpost.co.il/')).toMatchObject({ delivery_carrier: 'israel-post' });
    expect(named('Israel Post', 'https://www.ups.com/track')).not.toHaveProperty('delivery_carrier');
  });

  it('reads a finished return, kept in the order the table lists scans of one second', () => {
    const result = parseGcxTracking(fixture('returned.html'), 'SN6629790');
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update_local: '2026-05-04T13:09:07' });
    expect(result.events!.slice(0, 2).map(event => event.description)).toEqual(['Returned Finished', 'Return to warehouse']);
  });

  it('reports the tracker’s explicit answer for a number it cannot find as not found', async () => {
    expect(() => parseGcxTracking(fixture('not-found.html'), 'GCX-SN6629790')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(html(fixture('form.html')))
      .mockResolvedValueOnce(html(fixture('not-found.html').replace('value="GCX-SN6629790"', 'value="SN6629790"')));
    await expect(tracker(fetcher).track({ number: 'GCX-SN6629790' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('requires the reply to echo the requested number', () => {
    expect(() => parseGcxTracking(fixture('delivered.html'), 'SN7062052')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('does not take a changed page, a verification page or an outage for a missing parcel', async () => {
    expect(() => searchForm('<html><body>Maintenance</body></html>', 'SN8094856')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => searchForm('<html><head><title>Access Denied</title></head></html>', 'SN8094856'))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    const blank = fixture('not-found.html').replace(/<span id="LbSearchRes">[^<]*<\/span>/, '');
    expect(() => parseGcxTracking(blank, 'GCX-SN6629790')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const failing = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(html(fixture('form.html')))
      .mockResolvedValueOnce(html('<title>Runtime Error</title>', 500));
    await expect(tracker(failing).track({ number: 'SN8094856' })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('keeps the current status alone when the table lists no scan', () => {
    const empty = fixture('delivered.html').replace(/<table id="EventsTable"[\s\S]*?<\/table>/, '<table id="EventsTable"></table>');
    expect(parseGcxTracking(empty, 'SN8094856')).toMatchObject({
      status: 'delivered', summary_only: true, events: [], last_update_local: '2026-08-20T09:31:00',
    });
  });

  it('answers each wording of statuses.json by its stage, and the notice as a gap', () => {
    expect(statusMap.stage(null, normalizeStatusWording('Cleared Customs'))).toBe('in_transit');
    expect(statusMap.stage(null, normalizeStatusWording('נמסר לנמען'))).toBe('delivered');
    expect(statusMap.gaps.map(gap => gap.wording)).toEqual(['notification sent to recipient', 'נשלחה הודעה ללקוח']);
  });
});
