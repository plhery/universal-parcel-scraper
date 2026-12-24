import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, amalgamatedTrackingUrl } from './adapter.js';
import { normalizeAmalgamatedNumber, parseAmalgamated } from './parser.js';
import { amalgamatedStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '0000099';
const UNKNOWN = '0000098';

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const delivered = () => text('delivered.html');
const missing = () => text('not-found.html');
/** A scan as the table lists it. */
const row = (day: string, time: string, wording: string) => `<tr><td class="NTtrackDate NTprimary">${day}</td>`
  + `<td class="NTtrackTime NTprimary">${time}</td><td class="NTtrackAgent NTprimary">Driver: 0001</td>`
  + `<td class="NTtrackHistory NTprimary">${wording}</td></tr>`;
/** The not-found page for the number with these scans. */
const withRows = (...rows: string[]) => missing().replace(`>${UNKNOWN}<`, `>${NUMBER}<`).replace('</td></tr></table>', `</td></tr>${rows.join('')}</table>`);

describe('Amalgamated Distribution numbers', () => {
  it('takes six to twenty letters and digits, in either case', () => {
    expect(normalizeAmalgamatedNumber(` ${NUMBER.slice(0, 3)} ${NUMBER.slice(3)} `)).toBe(NUMBER);
    expect(normalizeAmalgamatedNumber('ab00001')).toBe('AB00001');
    for (const other of ['00001', 'AMALGAMATED', '0'.repeat(21), '0000099/1', '']) {
      expect(() => normalizeAmalgamatedNumber(other), other).toThrow('letters and digits');
    }
  });

  it('reads a link to the tracking page', () => {
    expect(parseTrackingInput(`https://online.amaldist.com.au/track/?item=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'amalgamated-distribution' });
  });

  it('refuses another shape before asking', async () => {
    const fetcher = replying(() => html(delivered()));
    await expect(carrier(fetcher).track({ number: '00001' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Amalgamated Distribution tracking', () => {
  it('asks the tracking page for the one number', async () => {
    const fetcher = replying(() => html(delivered()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe(`https://online.amaldist.com.au/track/?item=${NUMBER}`);
    expect(amalgamatedTrackingUrl(NUMBER)).toBe(fetcher.mock.calls[0]![0]);
  });

  it('reads the history newest first on Melbourne’s clock and the signatory, without the driver or the signature', async () => {
    const result = parseAmalgamated(delivered(), NUMBER);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Deliver', last_update: '2025-03-03T14:40:00+11:00', expected_delivery: null,
      signed_by: 'Sample Signatory', timezone: 'Australia/Melbourne',
      events: [
        { time: '2025-03-03T14:40:00+11:00', description: 'Deliver', stage: 'delivered', stage_source: 'carrier_map' },
        { time: '2025-03-03T09:05:00+11:00', description: 'Picked up', stage: 'accepted', stage_source: 'wording:language' },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/base64|Driver|0001|0002/);
    expect(viewerText(result)).not.toContain('Sample Signatory');
    await expect(carrier(replying(() => html(delivered()))).track({ number: NUMBER })).resolves.toEqual(result);
  });

  it('names nobody for a delivery without a signatory, or for one before the latest consignment', () => {
    const signed = 'Deliver<br><span class="NTsignedby">Sample Signatory</span>';
    for (const rows of [[row('3 Mar 2025', '2:40 PM', 'Deliver<br><span class="NTsignedby"> </span>')],
      [row('3 Mar 2025', '2:40 PM', signed), row('4 Mar 2025', '9:05 AM', 'Picked up')]]) {
      expect(parseAmalgamated(withRows(...rows), NUMBER)).not.toHaveProperty('signed_by');
    }
  });

  it('reads a winter scan on standard time', () => {
    const result = parseAmalgamated(withRows(row('22 Jul 2025', '3:50 PM', 'Deliver')), NUMBER);
    expect(result).toMatchObject({ last_update: '2025-07-22T15:50:00+10:00', status: 'delivered' });
  });

  it('reads the latest consignment of a number used again', () => {
    const result = parseAmalgamated(withRows(
      row('3 Mar 2025', '9:05 AM', 'Picked up'),
      row('3 Mar 2025', '2:40 PM', 'Deliver<br><span class="NTsignedby">Earlier Recipient</span>'),
      row('9 Jun 2025', '9:00 AM', 'Picked up'),
    ), NUMBER);
    expect(result.events?.map((event) => event.description)).toEqual(['Picked up']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_update: '2025-06-09T09:00:00+10:00' });
    // Without a new pickup, a later row is still the delivered consignment's.
    const same = parseAmalgamated(withRows(row('3 Mar 2025', '2:40 PM', 'Deliver'), row('3 Mar 2025', '6:00 PM', 'Synthetic note')), NUMBER);
    expect(same.events?.map((event) => event.description)).toEqual(['Synthetic note', 'Deliver']);
    expect(same).toMatchObject({ status: 'delivered', last_status_text: 'Synthetic note' });
  });

  it('keeps scans of one minute in the page’s order and stages another wording by the shared rules or not at all', () => {
    const result = parseAmalgamated(withRows(
      row('3 Mar 2025', '9:05 AM', 'Picked up'),
      row('3 Mar 2025', '1:20 PM', 'Out for delivery'),
      row('3 Mar 2025', '1:20 PM', 'Synthetic note'),
    ), NUMBER);
    expect(result.events?.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Synthetic note', undefined, undefined], ['Out for delivery', 'out_for_delivery', 'wording:language'], ['Picked up', 'accepted', 'wording:language'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Synthetic note' });
    expect(parseAmalgamated(withRows(row('3 Mar 2025', '9:05 AM', 'Synthetic note')), NUMBER)).toMatchObject({ status: 'unknown' });
  });

  it('reads the heading alone as not found, though the site’s footer loads a reCAPTCHA', async () => {
    expect(missing()).toMatch(/recaptcha\/api\.js[\s\S]*g-recaptcha/);
    const fetcher = replying(() => html(missing()));
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseAmalgamated(missing(), UNKNOWN)).toThrow(NotFoundError);
  });

  it('keeps a moved route, a firewall page, a rate limit and an outage apart from a missing parcel', async () => {
    const cases: [Response, string][] = [
      [html('', { status: 302, headers: { Location: 'https://www.amaldist.com.au/' } }), 'transport'],
      [html('<html><body><h1>Not Found</h1></body></html>', { status: 404 }), 'transport'],
      [html('<html><title>Access Denied</title></html>', { status: 403 }), 'challenge'],
      [html('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [html('', { status: 500 }), 'indeterminate'],
      [html('', { status: 503 }), 'maintenance'],
      [html('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
      [html('<html><body><form><div class="g-recaptcha" data-sitekey="synthetic"></div></form></body></html>'), 'challenge'],
      [html('<html><body><h2>Database Error</h2></body></html>'), 'schema'],
      [html(''), 'schema'],
      // The page repeats another number than the one asked.
      [html(missing()), 'indeterminate'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('leaves another number and a changed page open or failed, never found', () => {
    expect(() => parseAmalgamated(delivered().replace(`>${NUMBER}<`, '>0000097<'), NUMBER)).toThrow('another number');
    expect(() => parseAmalgamated(delivered().replace(`>${NUMBER}<`, '><'), NUMBER)).toThrow('without the number asked');
    expect(() => parseAmalgamated(delivered().replaceAll('NTtrackInfo', 'NTtrackOther'), NUMBER)).toThrow('unexpected page');
    expect(() => parseAmalgamated(delivered().replace('NTtrackTable', 'NTtrackOther'), NUMBER)).toThrow('unexpected page');
    // The site's page without the tracker, its contact form's reCAPTCHA v3 scripts kept, is a changed page, not a check.
    expect(() => parseAmalgamated(missing().replace(/<div id="NTtrackInfo">[\s\S]*?<\/div>/, ''), UNKNOWN)).toThrow('unexpected page');
    expect(() => parseAmalgamated(withRows(row('3 Mar 2025', '2:40 PM', '')), NUMBER)).toThrow('invalid scan');
    for (const [day, time] of [['31 Feb 2025', '2:40 PM'], ['3 Mar 2025', '14:40'], ['', '2:40 PM'], ['3 Mar 2025', '']]) {
      expect(() => parseAmalgamated(withRows(row(day!, time!, 'Deliver')), NUMBER), `${day} ${time}`).toThrow('invalid scan');
    }
  });
});

describe('Amalgamated Distribution status map', () => {
  it('stages every wording it lists, and the app reads it', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
      expect(amalgamatedStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'amalgamated-distribution', providerCode: null, description: 'Deliver' }))
      .toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'amalgamated-distribution', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
