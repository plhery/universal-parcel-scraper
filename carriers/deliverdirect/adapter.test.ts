import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter } from './adapter.js';
import { ecomTrackingUrl } from './ecomtracking.js';
import numbers from './numbers.json' with { type: 'json' };
import { DELIVERDIRECT, normalizeDeliverDirectNumber, parseDeliverDirect } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample, as its link gives it and as the page labels it, and an invented waybill of its shape.
const NUMBER = numbers.records[0]!.number;
const LABEL = `${NUMBER.slice(0, 3)}-${NUMBER.slice(3)}`;
const UNKNOWN = 'ZZZ00000000';
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const STAGES = ['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered'];

describe('DeliverDirect numbers', () => {
  it('takes the prefix and 8 to 11 digits, with or without the hyphen the page prints', () => {
    expect(normalizeDeliverDirectNumber(` ${LABEL.toLowerCase()} `)).toBe(NUMBER);
    expect(normalizeDeliverDirectNumber('XDL12345678901')).toBe('XDL12345678901');
    // A prefix no firm of the platform is known to own is asked too.
    expect(normalizeDeliverDirectNumber('ZZZ-31415926')).toBe('ZZZ31415926');
    for (const other of ['', 'XDL1234567', 'XDL123456789012', '12345678901', 'XD12345678', 'XDL-ABCDEFGH', `${NUMBER},${UNKNOWN}`]) {
      expect(() => normalizeDeliverDirectNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('is not detected, so preflight never asks it', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('deliverdirect');
    expect(recognitionCandidates(NUMBER).map((candidate) => candidate.carrier)).not.toContain('deliverdirect');
  });

  it('reads its tracking links, by axb and by awbNumber, on each path of the page', () => {
    for (const url of [`https://www.deliverdirect.com/EcomTracking?axb=${NUMBER}`, `https://deliverdirect.com/tracking?awbNumber=${NUMBER}`,
      `https://www.deliverdirect.com/ecomtracking?awbNumber=${NUMBER}&culture=en-US`]) {
      expect(parseTrackingInput(url), url).toMatchObject({ trackingNumber: NUMBER, carrier: 'deliverdirect', source: 'link' });
    }
    // The site's form sends an airline air waybill to /Tracking with its prefix apart: that page is not this tracker.
    expect(parseTrackingInput('https://www.deliverdirect.com/Tracking?awbPrefix=006&awbNumber=31415926')).not.toMatchObject({ carrier: 'deliverdirect' });
  });
});

describe('DeliverDirect tracking page', () => {
  it('reads the table: code, wording, airport and the station wall clock', () => {
    const result = parseDeliverDirect(page('delivered'), LABEL);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'DDL',
      last_status_text: 'The Shipment is delivered (DRIVER RELEASE)', last_update: null, last_update_local: '2025-03-12T14:31:00', expected_delivery: null });
    expect(result.events).toHaveLength(7);
    expect(result.events![0]).toEqual({ local_time: '2025-03-12T14:31:00', description: 'The Shipment is delivered (DRIVER RELEASE)',
      provider_code: 'DDL', location: 'ATL', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.map((event) => event.stage)).toEqual(STAGES);
    expect(result.events!.map((event) => event.provider_code)).toEqual(['DDL', 'GDL', 'RCF', 'PCK', 'DEP', 'RCS', 'BKD']);
    // ATL72 and PHX01 are stations of the Atlanta and Phoenix airports.
    expect(result.events!.map((event) => event.location)).toEqual(['ATL', 'ATL', 'ATL', 'ATL', 'PHX', 'PHX', 'ATL']);
    expect(result.events!.at(-1)!.local_time).toBe('2025-03-04T12:00:00');
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/DL1669|DL707T|2\.0000/);
  });

  it("dates each event on its station's airport clock", () => {
    const dated = dateLocalClocks('deliverdirect', parseDeliverDirect(page('delivered'), NUMBER)).events!;
    expect(dated.map((event) => [event.location, event.time_zone])).toEqual([
      ['ATL', 'America/New_York'], ['ATL', 'America/New_York'], ['ATL', 'America/New_York'], ['ATL', 'America/New_York'],
      ['PHX', 'America/Phoenix'], ['PHX', 'America/Phoenix'], ['ATL', 'America/New_York'],
    ]);
    expect(dated[0]).toMatchObject({ local_time: '2025-03-12T14:31:00', time: '2025-03-12T14:31:00-04:00' });
    expect(dated[5]).toMatchObject({ local_time: '2025-03-05T09:43:00', time: '2025-03-05T09:43:00-07:00' });
  });

  it('reads the list when the page has no table, with the code only where the list gives one', () => {
    const listed = parseDeliverDirect(page('delivered').replace(/<table[\s\S]*<\/table>/, ''), NUMBER);
    expect(listed.events!.map((event) => event.stage)).toEqual(STAGES);
    expect(listed.events!.map((event) => event.provider_code ?? null)).toEqual(['DDL', null, null, null, null, null, null]);
    expect(listed.events![5]).toMatchObject({ description: 'Shipment picked up at Goodyear. Estimated delivery date 03-10-2025', stage_source: 'carrier_map' });
    expect(listed.events!.map((event) => event.local_time)).toEqual(parseDeliverDirect(page('delivered'), NUMBER).events!.map((event) => event.local_time));
  });

  it('tells the day the pick-up estimates until a scan passes it or the parcel arrives', () => {
    const rows = (html: string, drop: number) => html.replace(/<table[\s\S]*<\/table>/, '')
      .replace(/(<ul class="timeline[^>]*>)([\s\S]*?)(<\/ul>)/, (_, open: string, items: string, close: string) =>
        `${open}${items.split(/(?=<li)/).filter((item) => item.startsWith('<li')).slice(drop).join('')}${close}`);
    const list = page('delivered');
    // Without the delivery and the round of the last days, the parcel is still before its day.
    const travelling = parseDeliverDirect(rows(list, 3), NUMBER);
    expect(travelling.current_stage).toBe('in_transit');
    expect(travelling.expected_delivery).toBe('2025-03-10');
    expect(parseDeliverDirect(rows(list, 3).replaceAll('delivery date 03-10-2025', 'delivery date 03-06-2025'), NUMBER).expected_delivery).toBeNull();
    expect(parseDeliverDirect(rows(list, 3).replaceAll('delivery date 03-10-2025', 'delivery date 13-40-2025'), NUMBER).expected_delivery).toBeNull();
    expect(parseDeliverDirect(list, NUMBER).expected_delivery).toBeNull();
  });

  it('checks the table day order against the list, whose label names the month', () => {
    const swapped = page('delivered').replace('07/03/2025 18:01', '03/07/2025 18:01');
    expect(() => parseDeliverDirect(swapped, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const relabelled = page('delivered').replace('Mar 07 18:01', 'Jul 03 18:01');
    expect(() => parseDeliverDirect(relabelled, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps a page about another waybill apart from an answer', () => {
    const other = page('delivered').replaceAll(LABEL, 'XDL-00000000');
    expect(() => parseDeliverDirect(other, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it("reads the portal's notice as not found, and only that notice", () => {
    expect(() => parseDeliverDirect(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The help form's waybill field, left out of the fixture, is empty on the portal's notice; another number there is another search.
    const named = page('not-found').replace('</body>', '<input type="hidden" name="AwbNumber" value="XDL00000000"></body>');
    expect(() => parseDeliverDirect(named, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const empty = page('not-found').replace(/Please review the tracking or order number you have entered\./, 'Please Enter your tracking or order number');
    expect(() => parseDeliverDirect(empty, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const blocked = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(() => parseDeliverDirect(blocked, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    // The portal's other pages name reCAPTCHA in their forms; a page without a result or its notice is a changed page.
    const form = '<html><head><title>DELIVER DIRECT - EcomTracking</title></head><body><div class="g-recaptcha"></div><input name="awbNumber"></body></html>';
    expect(() => parseDeliverDirect(form, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A tab whose list and table are empty lists the shipment without events; one without its list is a changed page.
    const listless = page('delivered').replace(/<li>[\s\S]*<\/li>/, '').replace(/<tbody>[\s\S]*<\/tbody>/, '<tbody></tbody>');
    expect(() => parseDeliverDirect(listless, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    const changed = page('delivered').replace(/<div class="tab-content">[\s\S]*$/, '</body></html>');
    expect(() => parseDeliverDirect(changed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('DeliverDirect tracking adapter', () => {
  it('opens the tracking page for the waybill, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(page('delivered')));
    await expect(carrier(fetcher).track({ number: LABEL })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://www.deliverdirect.com/EcomTracking?axb=${NUMBER}`);
    expect(ecomTrackingUrl(DELIVERDIRECT, NUMBER)).toBe(url);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    const headers = new Headers(init!.headers);
    expect(headers.has('cookie') || headers.has('authorization')).toBe(false);
    expect(carrier(fetcher)).toMatchObject({ id: 'deliverdirect', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the notice as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html(page('not-found')));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps redirects, missing routes, refusals and rate limits apart from a missing parcel', async () => {
    for (const [status, kind] of [[302, 'transport'], [404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html('', status));
      await expect(carrier(fetcher).track({ number: UNKNOWN }), String(status)).rejects.toMatchObject({ kind });
    }
  });

  it('reads once more after a request fails to reach the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(async () => html(page('delivered')));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('DeliverDirect statuses', () => {
  const sample = (wording: string) => wording.replace('<town>', 'Goodyear').replace('<airport>', 'Phoenix Airport').replace('<date>', '03-10-2025');

  it('answers each recorded code, and each wording without its code', () => {
    for (const { code, wording, stage } of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'deliverdirect', providerCode: code, description: sample(wording) }), code).toEqual({ kind: 'mapped', stage });
      expect(statusMapAnswer({ carrier: 'deliverdirect', providerCode: null, description: `${sample(wording)}.` }), wording).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'deliverdirect', providerCode: 'ZZZ', description: 'Shipment getting ready for delivery' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'deliverdirect', providerCode: null, description: normalizeStatusWording('Shipment picked up') })).toEqual({ kind: 'unknown' });
  });
});
