import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizePosteSrpskeNumber, parsePosteSrpskePage, POSTE_SRPSKE_FORM, POSTE_SRPSKE_LOOKUP, PosteSrpskeTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The public example of the tracker's files, Pošte Srpske's reply for it, and invented items' pages.
const returned = fixture('returned-public.html');
const merged = fixture('merged-synthetic.html');
const missing = fixture('not-found-synthetic.html');
const PUBLIC = 'RG945537301HR';
const SYNTHETIC = 'RR000000005BA';
const OTHER = 'RR000000014BA';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The synthetic page with its offices marked as another post's. */
const elsewhere = merged.replaceAll('<small>PS</small>', '<small>BH</small>').replaceAll('Pošte Srpske a.d. Banja Luka', 'JP BH Pošta d.o.o. Sarajevo');

describe('Pošte Srpske pages', () => {
  it('reads the item’s rows newest first on the posts’ wall clock, staged by the page’s wordings', () => {
    const { result, scannedByPosteSrpske } = parsePosteSrpskePage(returned, PUBLIC.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location, provider_code, stage])).toEqual([
      ['2026-08-19T14:42:11', 'The item dispatched from the post office', 'Gradiška, 78400', '21', 'exception'],
      ['2026-08-18T14:21:41', 'The item returned to sender', 'Gradiška, 78400', '11', 'exception'],
      ['2026-08-18T07:50:47', 'The item in delivery process', 'Gradiška, 78400', '17', 'out_for_delivery'],
      ['2026-08-18T07:47:03', 'The item arrived in the post office', 'Gradiška, 78400', '22', 'in_transit'],
      ['2026-08-17T11:47:43', 'The item arrived inbound and dispatched from the Office of Exchange', 'IP Banjaluka, 78003', '52', 'in_transit'],
      ['2026-08-17T11:28:58', 'The item arrived inbound and dispatched from the Office of Exchange', 'IP Banjaluka, 78003', '52', 'in_transit'],
      ['2026-08-15T15:03:27', 'The item dispatched from the post office', 'IP Sarajevo, 71003', '21', 'in_transit'],
    ]);
    expect(result.events!.some((event) => 'time' in event)).toBe(false);
    // The office sends the item back, and it is on its way to the sender from then on.
    expect(result.events!.map((event) => event.provider_leg ?? null)).toEqual(['return', 'return', null, null, null, null, null]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_update: null, last_update_local: '2026-08-19T14:42:11' });
    expect(scannedByPosteSrpske).toBe(true);
  });

  it('keeps the offset an international row states and leaves a merged international record to its domestic row', () => {
    const { result, scannedByPosteSrpske } = parsePosteSrpskePage(merged, SYNTHETIC);
    expect(result.events!.map(({ time, local_time, description, location }) => [time ?? null, local_time, description, location])).toEqual([
      [null, '2026-01-06T08:00:00', 'The item sent abroad - Outbound', 'IP Banjaluka, 78003'],
      ['2026-01-05T19:30:00+01:00', '2026-01-05T19:30:00', 'Departure from outward OE', 'BANJA LUKA, 78003'],
      [null, '2026-01-05T14:00:00', 'The item dispatched from the post office', 'Banja Luka, 78000'],
      [null, '2026-01-05T09:15:00', 'The item accepted in post office', 'Banja Luka, 78000'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'The item sent abroad - Outbound' });
    expect(scannedByPosteSrpske).toBe(true);
    // The other posts' rows are read too, but say nothing of Pošte Srpske.
    expect(parsePosteSrpskePage(elsewhere, SYNTHETIC).scannedByPosteSrpske).toBe(false);
  });

  it('reads its notices for an unknown item as not found, and other notices and numbers as inconclusive', () => {
    expect(() => parsePosteSrpskePage(missing, SYNTHETIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [missing.replace('There are currently no events', 'The service is currently unavailable'),
      missing.replace(/<p class="notice error"[^>]*>[^<]*<\/p>/, '')]) {
      expect(() => parsePosteSrpskePage(body, SYNTHETIC), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parsePosteSrpskePage(missing, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePosteSrpskePage(returned, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads an empty table as without history, block pages as challenges and other pages as schema errors', () => {
    const empty = merged.replace(/<tbody>[\s\S]*<\/tbody>/, '<tbody></tbody>');
    expect(() => parsePosteSrpskePage(empty, SYNTHETIC)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePosteSrpskePage('<html><title>Just a moment...</title></html>', SYNTHETIC)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', merged.replace('<span>05.01.2026.</span>', '<span>31.02.2026.</span>'),
      merged.replace('<span>14:00:00</span>', '<span>14:00</span>'), merged.replace('UTC+01:00</span>', 'UTC+1</span>'),
      merged.replace('data-source="gtt"', 'data-source="other"'), merged.replace('Shipment Status', 'Status'),
      merged.replace('The item dispatched from the post office', ''), merged.replace('</table>', '</table><table id="tabelica"></table>')]) {
      expect(() => parsePosteSrpskePage(body, SYNTHETIC), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes UPU S10 numbers of any post with a valid check digit', () => {
    expect(normalizePosteSrpskeNumber(' rg 945 537 301 hr ')).toBe(PUBLIC);
    for (const other of ['RG945537302HR', 'RG94553730HR', '945537301', `${PUBLIC}1`]) {
      expect(() => normalizePosteSrpskeNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the post’s names; recognition asks it about Bosnian items, which keep the postal answer', () => {
    for (const name of ['Pošte Srpske', 'Poste Srpske', 'Поште Српске']) expect(carrierIdFromName(name), name).toBe('poste-srpske');
    expect(detectCarrierMatch(SYNTHETIC)).toMatchObject({ carrier: 'intl-post' });
    expect(recognitionAskedCarriers(SYNTHETIC)).toEqual(expect.arrayContaining(['bh-posta', 'poste-srpske']));
    expect(recognitionAskedCarriers(PUBLIC)).not.toContain('poste-srpske');
    expect(recognitionAskedCarriers('RR000000004BA')).not.toContain('poste-srpske');
  });
});

describe('Pošte Srpske tracker', () => {
  const tracker = (number: string, reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, String(init?.body), new Headers(init?.headers).get('referer')])
        .toEqual([POSTE_SRPSKE_LOOKUP, 'POST', `prbr=${number}`, POSTE_SRPSKE_FORM]);
      return reply();
    });
    return { fetcher, tracker: new PosteSrpskeTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the form does and reads its answers, a missing item’s with HTTP 502', async () => {
    await expect(tracker(PUBLIC, html(returned)).tracker.fetch(PUBLIC)).resolves.toMatchObject({ status: 'exception' });
    await expect(tracker(SYNTHETIC, html(missing, 502)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'not_found' });
    // Another 502 is an outage, even with rows.
    await expect(tracker(SYNTHETIC, html(merged, 502)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(SYNTHETIC, html('<html>Bad gateway</html>', 502)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('recognizes an item only once Pošte Srpske’s own offices scanned it', async () => {
    await expect(adapter(environment(tracker(SYNTHETIC, html(merged)).fetcher)).recognize!(SYNTHETIC)).resolves.toMatchObject({ known: true });
    await expect(adapter(environment(tracker(SYNTHETIC, html(elsewhere)).fetcher)).recognize!(SYNTHETIC)).resolves.toEqual({ known: false });
    await expect(adapter(environment(tracker(SYNTHETIC, html(missing, 502)).fetcher)).recognize!(SYNTHETIC)).resolves.toEqual({ known: false });
    const { fetcher } = tracker(SYNTHETIC, html(merged));
    await expect(adapter(environment(fetcher)).recognize!('RR000000004BA')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(SYNTHETIC, html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(SYNTHETIC, html('', 429)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(SYNTHETIC, html('<html></html>', 404)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(SYNTHETIC, html('', 301)).tracker.fetch(SYNTHETIC)).rejects.toMatchObject({ kind: 'transport' });
  });
});
