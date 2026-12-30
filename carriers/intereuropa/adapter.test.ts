import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseTrackingInput } from '../../core/detection/index.js';
import { isPartialAnswer } from '../../core/result/partial.js';
import { resolveResult } from '../../core/result/resolve.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, INTEREUROPA_FORM, intereuropaLookup, IntereuropaTracker, normalizeIntereuropaNumber, parseIntereuropaPage } from './adapter.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const registered = fixture('registered.html');
const listed = fixture('without-status.html');
const missing = fixture('not-found.html');
// The synthetic order, the public one the page holds without a status and the invented number.
const NUMBER = 'NRHR000000199';
const LISTED = 'NRSI250492165';
const UNKNOWN = 'NRHR000000001';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const HEADINGS = /(<td class="HeaderB">LOKACIJA<\/td>\s*<\/tr>)[^]*?(<\/table>)/;
/** The order's page with these status rows, newest first. */
const withRows = (...rows: string[][]) => registered.replace(HEADINGS, (_all, head: string, end: string) => `${head}${rows
  .map((cells) => `<tr>${cells.map((cell) => `<td style="color:black;">${cell}</td>`).join('')}</tr>`).join('')}${end}`);
const CONFIRMED = ['NARUDŽBA POTVRĐENA', '1', '1,25', '04. 11. 2026 13:05:40', 'INTEREUROPA SAMOBOR'];
/** The confirmed row with another text in one cell. */
const cell = (index: number, text: string) => CONFIRMED.map((value, at) => (at === index ? text : value));
const REGISTERED = ['NARUDŽBA REGISTRIRANA', '1', '1,25', '04. 11. 2026 05:12:09', 'INTEREUROPA SAMOBOR'];

describe('Intereuropa pages', () => {
  it('reads the order’s statuses in English, newest first, on the clock of its countries', () => {
    const result = parseIntereuropaPage(registered, NUMBER.toLowerCase());
    expect(result).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', last_status_text: 'Order confirmed',
      last_update: '2026-11-04T13:05:40+01:00', expected_delivery: null, weight_kg: 1.25,
      events: [
        { time: '2026-11-04T13:05:40+01:00', description: 'Order confirmed', original_description: 'NARUDŽBA POTVRĐENA',
          location: 'INTEREUROPA SAMOBOR', stage: 'registered', stage_source: 'carrier_map' },
        { time: '2026-11-04T05:12:09+01:00', description: 'Order registered', original_description: 'NARUDŽBA REGISTRIRANA',
          location: 'INTEREUROPA SAMOBOR', stage: 'registered', stage_source: 'carrier_map' },
      ],
    });
    expect(isPartialAnswer(result)).toBe(false);
  });

  it('shows a status its map does not know in its own words, without a stage, and says that the history is not whole', () => {
    const fresh = ['NEKI NOVI STATUS', '1', '1,25', '05. 11. 2026 09:00:00', 'INTEREUROPA RIJEKA'];
    const result = parseIntereuropaPage(withRows(fresh, CONFIRMED, REGISTERED), NUMBER);
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['NEKI NOVI STATUS', undefined], ['Order confirmed', 'registered'], ['Order registered', 'registered']]);
    expect(result).toMatchObject({ history_truncated: true, current_stage: 'registered', last_status_text: 'NEKI NOVI STATUS' });
    expect(isPartialAnswer(result)).toBe(true);
    // Unmapped wording is told by the source the shared result gives it.
    expect(resolveResult(result).events[0]).toMatchObject({ description: 'NEKI NOVI STATUS', stage_source: 'none' });
    const alone = parseIntereuropaPage(withRows(fresh), NUMBER);
    expect(alone).toMatchObject({ status: 'unknown', events: [{ description: 'NEKI NOVI STATUS' }] });
    expect(alone).not.toHaveProperty('current_stage');
  });

  it('reads the English of a status in two languages, the first cut at its start', () => {
    const both = (text: string) => [text, '1', '1,25', '06. 11. 2026 10:20:30', 'INTEREUROPA SAMOBOR'];
    const result = parseIntereuropaPage(withRows(both('TAVLJENO#EN#DELIVERED'), CONFIRMED, REGISTERED), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered' });
    expect(result.events![0]).toEqual({ time: '2026-11-06T10:20:30+01:00', description: 'Delivered', location: 'INTEREUROPA SAMOBOR',
      stage: 'delivered', stage_source: 'carrier_map' });
    // The words as they were shown before, in stored rows.
    expect(statusMap.stage(null, 'tavljeno#en#delivered')).toBe('delivered');
    expect(parseIntereuropaPage(withRows(both('NEKI STATUS#EN#SOME NEW STATUS'), CONFIRMED), NUMBER))
      .toMatchObject({ last_status_text: 'SOME NEW STATUS', history_truncated: true, current_stage: 'registered' });
  });

  it('keeps one copy of a repeated status, orders them by their clocks and takes a weight they agree on', () => {
    const summer = ['PREVZETO, BREZ PRIPOMB', '2', '1.204,5', '01. 07. 2026 08:30:00', ''];
    const result = parseIntereuropaPage(withRows(REGISTERED, CONFIRMED, CONFIRMED, summer), NUMBER);
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location ?? null, stage])).toEqual([
      ['2026-11-04T13:05:40+01:00', 'Order confirmed', 'INTEREUROPA SAMOBOR', 'registered'],
      ['2026-11-04T05:12:09+01:00', 'Order registered', 'INTEREUROPA SAMOBOR', 'registered'],
      ['2026-07-01T08:30:00+02:00', 'Collected from the sender', null, 'accepted'],
    ]);
    expect(result).not.toHaveProperty('weight_kg');
    expect(parseIntereuropaPage(withRows(summer), NUMBER).weight_kg).toBe(1204.5);
    expect(parseIntereuropaPage(withRows(cell(2, '-')), NUMBER)).not.toHaveProperty('weight_kg');
  });

  it('tells an order without a status from an unknown number', () => {
    expect(() => parseIntereuropaPage(listed, LISTED)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseIntereuropaPage(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseIntereuropaPage(registered, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads block pages as challenges and changed pages as schema errors', () => {
    expect(() => parseIntereuropaPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', registered.replace('LOKACIJA', 'MJESTO'), withRows(CONFIRMED.slice(0, 4)), withRows([...CONFIRMED, 'x']),
      withRows(cell(0, '')), withRows(cell(3, '31. 02. 2026 13:05:40')), withRows(cell(3, '04. 11. 2026'))]) {
      expect(() => parseIntereuropaPage(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes order numbers only', () => {
    expect(normalizeIntereuropaNumber(' nrsi 250 492 165 ')).toBe(LISTED);
    for (const other of ['NRSI25049216', 'NRSI2504921651', '00038300750000682101', 'NR00250492165']) {
      expect(() => normalizeIntereuropaNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads its links', () => {
    expect(parseTrackingInput(intereuropaLookup(NUMBER))).toMatchObject({ carrier: 'intereuropa', trackingNumber: NUMBER });
  });
});

describe('Intereuropa tracker', () => {
  const tracker = (number: string, reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([intereuropaLookup(number), INTEREUROPA_FORM]);
      return reply();
    });
    return { fetcher, tracker: new IntereuropaTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('opens the page the form opens and reads its answers', async () => {
    expect(intereuropaLookup(NUMBER)).toBe(`https://orders.intereuropa.si/ietracking/GetPaketInfo.aspx?Input=${NUMBER}&Input2=&Action=`);
    await expect(tracker(NUMBER, html(registered)).tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'registered' });
    await expect(tracker(LISTED, html(listed)).tracker.fetch(LISTED)).rejects.toMatchObject({ name: 'NoHistoryError' });
    const { fetcher } = tracker(UNKNOWN, html(missing));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(NUMBER, html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(NUMBER, html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(NUMBER, html('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(NUMBER, html('', 301)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
