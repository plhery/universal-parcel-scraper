import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { STAGES } from '../../core/status/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { load } from '../../core/transport/html.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';
import { DhlEcommerceUkTracker, adapter } from './adapter.js';
import { normalizeDhlEcommerceUkNumber, parseDhlEcommerceUk } from './parser.js';
import { dhlEcommerceUkStage, statusMap } from './status.js';

const NUMBER = '99999999999981';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const environment = (fetcher: typeof fetch) => ({ trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {}, fetcher });
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

describe('DHL eCommerce UK parser', () => {
  it('reads a delivered shipment, newest scan first', () => {
    const result = normalizeCarrierResult(parseDhlEcommerceUk(fixture('delivered'), NUMBER));
    expect(result.status).toBe('delivered');
    expect(result.current_stage).toBe('delivered');
    expect(result.last_status_text).toBe('Your shipment is delivered');
    expect(result.last_update).toBe('2026-04-03T18:19:00+01:00');
    expect(result.delivered_at).toBe('2026-04-03T18:19:00+01:00');
    expect(result.expected_delivery).toBeNull();
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    expect(result.events?.[0]).toMatchObject({ stage_source: 'carrier_map' });
  });

  it('keeps the planned day while the shipment is on its way', () => {
    const result = parseDhlEcommerceUk(fixture('in-transit'), NUMBER);
    expect(result.status).toBe('in_transit');
    expect(result.expected_delivery).toBe('2026-04-03');
    expect(result.delivered_at).toBeUndefined();
  });

  it('keeps a planned day that has passed until a visit fails or a problem comes', () => {
    const late = fixture('in-transit').replace('due to be delivered on Friday 03rd April 2026', 'due to be delivered on Thursday 02nd April 2026');
    expect(parseDhlEcommerceUk(late, NUMBER).expected_delivery).toBe('2026-04-02');
    const pointed = late.replace('Your shipment is due to be delivered on', `Your shipment ${NUMBER} (1 parcel expected) is due to be delivered to your ServicePoint on`);
    expect(parseDhlEcommerceUk(pointed, NUMBER).expected_delivery).toBe('2026-04-02');
    const $ = load(late);
    const row = $('tr').filter((_, node) => /^\d/.test($(node).children('td').first().text().trim())).first();
    for (const [text, stage] of [['Delivery Attempted', 'failed_attempt'],
      ["We're sorry but your shipment was refused on delivery. Please contact your sender for further information", 'exception']] as const) {
      const scan = row.clone(); scan.children('td').eq(2).text(text); row.before(scan);
      expect(parseDhlEcommerceUk($.html(), NUMBER), text).toMatchObject({ current_stage: stage, expected_delivery: null });
      scan.remove();
    }
  });

  it('follows the newest row when a depot scan comes after a delivery scan', () => {
    const row = (date: string, clock: string, text: string) => `<tr><td>${date}</td><td>${clock}</td><td>${text}</td></tr>`;
    const page = fixture('in-transit').replace('<tr><td nowrap="nowrap">03rd April 2026',
      `${row('04th April 2026', '01:32', `Your shipment ${NUMBER} is at the delivery depot`)}${row('03rd April 2026', '15:10', `Your shipment ${NUMBER} is delivered`)}<tr><td nowrap="nowrap">03rd April 2026`);
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result.current_stage).toBe('in_transit');
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads rows that name no shipment', () => {
    const page = fixture('delivered').replace(`Your shipment ${NUMBER} is delivered</td>`, 'Collected</td>')
      .replace(`Your shipment ${NUMBER} is out for delivery</td>`, 'Delivery Attempted</td>');
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-04-03T18:19:00+01:00', last_status_text: 'Collected' });
    expect(result.events?.slice(0, 2)).toMatchObject([{ stage: 'delivered' }, { description: 'Delivery Attempted', stage: 'failed_attempt' }]);
  });

  it('reads "Collected" at the minute of the collection from the sender as that collection', () => {
    const page = fixture('in-transit').replace('<tr><td nowrap="nowrap">01st April 2026', '<tr><td>01st April 2026</td><td>13:15</td><td>Collected</td></tr><tr><td nowrap="nowrap">01st April 2026');
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result.current_stage).toBe('in_transit');
    expect(result.events?.slice(-2)).toMatchObject([{ description: 'Collected', stage: 'accepted', stage_source: 'none' }, { stage: 'accepted' }]);
  });

  it('reads a return the headline announces after a refusal', () => {
    const row = (clock: string, text: string) => `<tr><td>03rd April 2026</td><td>${clock}</td><td>${text}</td></tr>`;
    const page = fixture('in-transit')
      .replace(/<h3>[^<]*<\/h3>/, `<h3>Your shipment ${NUMBER} (1 parcel expected) has now been returned to the sender. Please contact your sender for further information</h3>`)
      .replace('<tr><td nowrap="nowrap">03rd April 2026', `${row('14:09', `Your shipment ${NUMBER} is at the delivery depot`)}${row('10:39', `We’re sorry but your shipment ${NUMBER} was refused on delivery. Please contact your sender for further information`)}<tr><td nowrap="nowrap">03rd April 2026`);
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null,
      last_status_text: 'Your shipment (1 parcel expected) has now been returned to the sender. Please contact your sender for further information' });
    expect(result.events?.slice(0, 2).map((event) => event.stage)).toEqual(['in_transit', 'exception']);
  });

  it('reads an address the sender gave that cannot be found as a problem, with no attempt', () => {
    const row = `<tr><td>03rd April 2026</td><td>15:02</td><td>We’re sorry but we haven’t been able to locate the delivery address from the information provided by the sender.</td></tr>`;
    const page = fixture('in-transit').replace('<tr><td nowrap="nowrap">03rd April 2026', `${row}<tr><td nowrap="nowrap">03rd April 2026`);
    expect(parseDhlEcommerceUk(page, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads a winter clock in British time', () => {
    const page = fixture('delivered').replaceAll('April', 'January');
    expect(normalizeCarrierResult(parseDhlEcommerceUk(page, NUMBER)).last_update).toBe('2026-01-03T18:19:00+00:00');
  });

  it('names who signed for the delivery, without the sender reference', () => {
    const result = parseDhlEcommerceUk(fixture('delivered'), NUMBER);
    expect(result.signed_by).toBe('Example');
    const page = fixture('delivered').replace('Signed for by Example on', 'Signed for by Jane Example on');
    const signed = parseDhlEcommerceUk(page, NUMBER);
    expect(signed.signed_by).toBe('Jane Example');
    expect(viewerText(signed)).not.toContain('Jane Example');
    expect(parseDhlEcommerceUk(fixture('in-transit'), NUMBER)).not.toHaveProperty('signed_by');
    const output = JSON.stringify(result);
    expect(output).not.toMatch(/REF-EXAMPLE|Signed for/);
    expect(output).not.toContain(NUMBER);
  });

  it('says where a delivered shipment was left, and takes a status in the name’s place for no signer', () => {
    const under = (name: string, words: string) => parseDhlEcommerceUk(
      fixture(name).replace(/(SecondaryDesc"[^>]*>)[^<]*/, `$1 ${words} `), NUMBER);
    const left = under('delivered', 'Left in a safe place: By The Example Gate');
    expect(left).toMatchObject({ status: 'delivered', delivery_note: 'Left in a safe place: By The Example Gate' });
    expect(left).not.toHaveProperty('signed_by');
    expect(viewerText(left)).not.toContain('Example Gate');
    expect(under('in-transit', 'Left in a safe place: By The Example Gate')).not.toHaveProperty('delivery_note');
    expect(under('delivered', 'Left in a safe place:')).not.toHaveProperty('delivery_note');
    expect(under('delivered', 'Signed for by Delivered on Friday 03rd April 2026 at 18:19')).not.toHaveProperty('signed_by');
  });

  it('keeps an unlisted sentence without a stage', () => {
    const page = fixture('in-transit').replace(`Your shipment ${NUMBER} is at the delivery depot</td>`, `Your shipment ${NUMBER} is held for inspection</td>`);
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result.status).toBe('unknown');
    expect(result.events?.[0]).toEqual({ description: 'Your shipment is held for inspection', time: '2026-04-03T01:32:00+01:00' });
  });

  it('reads the row with the planned delivery day in transit, as a provider relays it too', () => {
    const page = fixture('in-transit').replace(`Your shipment ${NUMBER} is at the delivery depot</td>`, `Your shipment ${NUMBER} is due to be delivered on Saturday 04th April 2026</td>`);
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.[0]).toMatchObject({ description: 'Your shipment is due to be delivered on Saturday 04th April 2026', stage: 'in_transit' });
    expect(statusMap.stage(null, `Your shipment ${NUMBER} is due to be delivered on Saturday 04th April 2026`)).toBe('in_transit');
    expect(dhlEcommerceUkStage('Your shipment is due to be delivered on Saturday')).toBeUndefined();
  });

  it('reads the page notice as a missing shipment', () => {
    expect(() => parseDhlEcommerceUk(fixture('missing'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('does not read an empty page, a block or another notice as a missing shipment', () => {
    expect(() => parseDhlEcommerceUk(fixture('no-lookup'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDhlEcommerceUk('<html><body>Request Rejected. Your support ID is 1</body></html>', NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDhlEcommerceUk(fixture('missing').replace('We are unable to find a match', 'We are unable to show'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a page about another shipment, and says which test the headline failed', () => {
    expect(() => parseDhlEcommerceUk(fixture('delivered'), '99990000000001'))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'DHL eCommerce UK returned a different shipment' }));
    const mixed = fixture('delivered').replace(`Your shipment ${NUMBER} is out for delivery`, 'Your shipment 99990000000001 is out for delivery');
    expect(() => parseDhlEcommerceUk(mixed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const unnamed = fixture('delivered').replaceAll(`our shipment ${NUMBER} `, 'our shipment ');
    expect(() => parseDhlEcommerceUk(unnamed, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'DHL eCommerce UK named the shipment neither in its headline nor in a scan' }));
  });

  it('reads a headline that names no shipment, or an empty one, where the scans name it', () => {
    const row = (clock: string, text: string) => `<tr><td>03rd April 2026</td><td>${clock}</td><td>${text}</td></tr>`;
    const page = (headline: string, ...rows: string[]) => fixture('in-transit').replace(/<h3>[^<]*<\/h3>/, `<h3>${headline}</h3>`)
      .replace('<tr><td nowrap="nowrap">03rd April 2026', `${rows.join('')}<tr><td nowrap="nowrap">03rd April 2026`);
    expect(parseDhlEcommerceUk(page('Your ServicePoint was closed', row('16:34', 'Your ServicePoint was closed')), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Your ServicePoint was closed' });
    expect(parseDhlEcommerceUk(page('', row('12:12', `Your shipment ${NUMBER} is part delivered`)), NUMBER)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('reads a missed delivery the headline apologises for, a ServicePoint day and a dated row with no message', () => {
    const row = (date: string, clock: string, text: string) => `<tr><td>${date}</td><td>${clock}</td><td>${text}</td></tr>`;
    const missed = `We're sorry but we haven’t been able to deliver your shipment ${NUMBER}`;
    const page = fixture('in-transit')
      .replace(/<h3>[^<]*<\/h3>/, `<h3>${missed} (1 parcel expected) as our driver was unable to gain access to the delivery address</h3>`)
      .replace('<tr><td nowrap="nowrap">03rd April 2026', [
        row('06th April 2026', '16:00', 'Delayed'),
        row('06th April 2026', '10:27', '\n   '),
        row('05th April 2026', '21:51', `Your shipment ${NUMBER} is due to be delivered to your ServicePoint on Tuesday 07th April 2026`),
        row('05th April 2026', '16:00', `${missed} as our driver was unable to gain access to the delivery address`),
        row('05th April 2026', '08:49', `Your shipment ${NUMBER} is at the delivery location`),
      ].join('') + '<tr><td nowrap="nowrap">03rd April 2026')
      .replace('due to be delivered on Friday 03rd April 2026', 'due to be delivered on Tuesday 07th April 2026');
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delayed', expected_delivery: '2026-04-07' });
    expect(result.events?.slice(0, 4).map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'failed_attempt', 'in_transit']);
    expect(result.events).toHaveLength(7);
    expect(JSON.stringify(result)).not.toContain(NUMBER);
    expect(statusMap.stage(null, `Your shipment ${NUMBER} is at the delivery location`)).toBe('in_transit');
    expect(statusMap.stage(null, `${missed} as our driver was unable to gain access to the delivery address`)).toBe('failed_attempt');
  });

  it('reads the round to a ServicePoint, the wait there and the recipient collecting the parcel as its delivery', () => {
    const row = (clock: string, text: string) => `<tr><td>03rd April 2026</td><td>${clock}</td><td>Your shipment ${NUMBER} ${text}</td></tr>`;
    const page = fixture('in-transit').replace('<tr><td nowrap="nowrap">03rd April 2026', [
      row('17:34', 'has been collected from your ServicePoint on Friday 03rd April 2026 at 17:34'),
      row('12:54', 'has been delivered to your ServicePoint and is available for collection'),
      row('12:53', 'is out for delivery to your ServicePoint'),
    ].join('') + '<tr><td nowrap="nowrap">03rd April 2026');
    const result = parseDhlEcommerceUk(page, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.slice(0, 3).map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery']);
    expect(dhlEcommerceUkStage('Your shipment has been collected from your ServicePoint')).toBeUndefined();
  });

  it('reads a headline and rows that name the shipment more than once', () => {
    const twice = fixture('delivered').replace(`<h3>Your shipment ${NUMBER} (1 parcel expected) is delivered`,
      `<h3>Your shipment ${NUMBER} (1 parcel expected) is delivered. Shipment ${NUMBER}`);
    expect(parseDhlEcommerceUk(twice, NUMBER)).toMatchObject({ status: 'delivered' });
    expect(JSON.stringify(parseDhlEcommerceUk(twice, NUMBER))).not.toContain(NUMBER);
  });

  it('rejects changed columns', () => {
    expect(() => parseDhlEcommerceUk(fixture('delivered').replace('<td>Message</td>', '<td>Photo</td>'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('accepts shipment and return numbers only', () => {
    expect(normalizeDhlEcommerceUkNumber(' 9999 9999 999981 ')).toBe(NUMBER);
    expect(normalizeDhlEcommerceUkNumber('999999999')).toBe('999999999');
    for (const value of ['', '1234567', '899999999', '999900000000001', 'JD014600000000000000']) {
      expect(() => normalizeDhlEcommerceUkNumber(value)).toThrow(InvalidInputError);
    }
  });

  it('maps every listed sentence to a known stage', () => {
    for (const entry of statuses.entries) {
      expect(STAGES).toContain(entry.stage);
      expect(dhlEcommerceUkStage(entry.wording.replace("'", '’'))).toBe(entry.stage);
    }
  });
});

describe('DHL eCommerce UK adapter', () => {
  it('asks the tracking page for the number and no postcode', async () => {
    const requests: string[] = [];
    const tracker = new DhlEcommerceUkTracker({ fetcher: async (input) => { requests.push(String(input)); return html(fixture('delivered')); } });
    const result = await tracker.fetch(NUMBER);
    expect(requests).toEqual([`https://track.dhlecommerce.co.uk/?con=${NUMBER}`]);
    expect(result.status).toBe('delivered');
  });

  it('reports a missing shipment and an unavailable page apart', async () => {
    await expect(new DhlEcommerceUkTracker({ fetcher: async () => html(fixture('missing')) }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(new DhlEcommerceUkTracker({ fetcher: async () => html('<html><body>Request Rejected</body></html>') }).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('recognizes a shipment the page knows', async () => {
    const instance = adapter(environment(async () => html(fixture('delivered'))));
    await expect(instance.recognize?.(NUMBER)).resolves.toEqual({ known: true, lastActivityAt: '2026-04-03T17:19:00.000Z', finished: true });
    const absent = adapter(environment(async () => html(fixture('missing'))));
    await expect(absent.recognize?.(NUMBER)).resolves.toEqual({ known: false });
    await expect(absent.recognize?.('JVGL9999999980')).resolves.toEqual({ known: false });
  });

  it('asks recognition only about the ranges its page shows', () => {
    const asked = (number: string) => recognitionCandidates(number, { hint: 'dhl-ecommerce-uk' }).map(({ carrier }) => carrier);
    for (const number of ['60120000000001', '31000000000001', '41000000000001', '55000000000001']) expect(asked(number)[0], number).toBe('dhl-ecommerce-uk');
    expect(detectCarrierMatch('12000000000001').candidates).toContain('dhl-ecommerce-uk');
    expect(asked('12000000000001')).not.toContain('dhl-ecommerce-uk');
  });
});
