import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { highlightNonce, parseHighlightReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const output: string = JSON.parse(found).data.output;
const NUMBER = 'HL2026020900001';
const withOutput = (html: string) => JSON.stringify({ success: true, data: { output: html } });
const page = (nonce: string) => `<script>var ewd_otp_php_data = {"nonce":"${nonce}","retrieving_results":""};</script>`;
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Highlight Express', () => {
  it('reads the statuses newest first at their wall clocks, once each, with their locations, staged by the shared wording rules', () => {
    const result = parseHighlightReply(found, ' hl2026020900001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-04-03T15:02:47', 'Cebu City', 'Delivered', 'delivered'],
      ['2026-04-03T07:30:00', 'Cebu City', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-30T16:40:12', 'Manila', 'Released by customs', 'in_transit'],
      ['2026-03-24T09:15:00', 'Manila', 'Arrived in Manila', 'in_transit'],
      ['2026-02-17T08:00:00', 'Tilbury', 'Loaded in container', 'in_transit'],
      ['2026-02-10T14:05:31', 'London', 'Box picked up', 'accepted'],
      ['2026-02-09T11:20:00', 'London', 'Booked', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-04-03T15:02:47', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/2 boxes|CONT0000001/);
  });

  it('reads other layouts of the time, and a row without a location', () => {
    const iso = output.replace('03-04-2026 15:02:47', '2026-04-03 15:02').replace('03-04-2026 07:30:00', '03/04/2026');
    expect(parseHighlightReply(withOutput(iso), NUMBER).events!.slice(0, 2).map((event) => event.local_time)).toEqual(['2026-04-03T15:02:00', '2026-04-03']);
    const twoColumns = "<div class='ewd-otp-order-results'><div class='ewd-otp-status-label'><div class='ewd-otp-statuses'>Arrived in Manila</div>"
      + "<div class='ewd-otp-statuses'>24-03-2026 09:15:00</div></div></div>";
    expect(parseHighlightReply(withOutput(twoColumns), NUMBER).events).toEqual([
      { local_time: '2026-03-24T09:15:00', description: 'Arrived in Manila', stage: 'in_transit', stage_source: 'wording:language' }]);
  });

  it('reads the plugin message for the number as not found, an order without statuses as no history, and the rest as inconclusive', () => {
    expect(() => parseHighlightReply(missing, 'HL0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHighlightReply(missing, 'HL0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const refused = JSON.stringify({ success: false, data: { output: 'You must be logged in to view this order.' } });
    expect(() => parseHighlightReply(refused, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHighlightReply(found, 'HL2026020900002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const empty = output.replace(/<div class="ewd-otp-status-history"[\s\S]*<\/div>\s*<\/div>\s*$/, '</div>');
    expect(() => parseHighlightReply(withOutput(empty), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const unnumbered = output.replace(/Shipping Number/, 'Reference');
    expect(parseHighlightReply(withOutput(unnumbered), 'HL2026020900002')).toMatchObject({ current_stage: 'delivered' });
  });

  it('refuses replies it cannot read, and reads a browser check as a challenge', () => {
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ success: true, data: {} }), withOutput('<p>Order</p>'),
      withOutput(output.replace('03-04-2026 15:02:47', '3 April 2026')), withOutput(output.replace('03-04-2026 15:02:47', '03-04-26 15:02:47')),
      withOutput(output.replace('03-04-2026 15:02:47', '31-04-2026 15:02:47')),
      withOutput("<div class='ewd-otp-order-results'><div class='ewd-otp-status-label'><div class='ewd-otp-statuses'>Delivered</div></div></div>")]) {
      expect(() => parseHighlightReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseHighlightReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('posts the number with the page nonce as the plugin does, and reads a fresh page when the tracker refuses the kept one', async () => {
    expect(highlightNonce(page('d48f32dba7'))).toBe('d48f32dba7');
    let nonce = 'aaaaaaaaaa';
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (String(url) === PAGE) return new Response(page(nonce), { status: 200 });
      const form = new URLSearchParams(String(init!.body));
      if (form.get('nonce') !== nonce) return new Response('-1', { status: 403 });
      return new Response(form.get('order_number') === NUMBER ? found : missing, { status: 200 });
    });
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'hl0000 000001' })).rejects.toMatchObject({ kind: 'not_found' });
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ order_number: 'HL0000000001', order_email: '',
      customer_notes_label: 'Add Note', action: 'ewd_otp_get_order', nonce: 'aaaaaaaaaa' });
    nonce = 'bbbbbbbbbb';
    await expect(tracker.recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    expect(fetcher.mock.calls.map(([called]) => String(called))).toEqual([PAGE, LOOKUP, LOOKUP, PAGE, LOOKUP]);
    for (const number of ['HL1', 'ABCDEFGH', 'HL0000;0001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('treats a refused nonce, a throttle, a page without a nonce and another HTTP answer as no answer about the number', async () => {
    const answering = (lookup: Response, first = page('aaaaaaaaaa')) => vi.fn<typeof fetch>()
      .mockImplementation(async (url) => (String(url) === PAGE ? new Response(first, { status: 200 }) : lookup.clone()));
    await expect(adapter(environment(answering(new Response('-1', { status: 403 })))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(adapter(environment(answering(new Response('', { status: 429 })))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(answering(new Response('', { status: 404 })))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    await expect(adapter(environment(answering(new Response(missing), '<html></html>'))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });
});
