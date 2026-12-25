import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, normalizeUnieuroNumber, parseUnieuroPage, UNIEURO_TRACKER, UnieuroTracker } from './adapter.js';
import { statusMap, unieuroStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

// A line's number, an order's number, and an order the tracker shows no line of.
const [LINE, ORDER, BARE] = numbers.records.map((record) => record.number) as [string, string, string];

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const page = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The delivered order's page with its markup changed. */
const edited = (change: (html: string) => string) => change(fixture('delivered'));

describe('Unieuro HTTP adapter', () => {
  it('asks the tracker for the number in its address, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new UnieuroTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${ORDER} `, { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${UNIEURO_TRACKER}?t=${ORDER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { Accept: 'text/html', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'direct', outcome: 'ok' }));
  });

  it("reads an order's first line, its steps newest first on Italy's wall clock", () => {
    const result = parseUnieuroPage(fixture('delivered'), ORDER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Consegnato', last_update: null, last_update_local: '2023-01-24T15:45:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2023-01-24T15:45:00', 'Consegnato', 'delivered'],
      ['2023-01-23T15:12:00', 'Ricevuto dal corriere', 'accepted'],
      ['2023-01-23T10:35:00', 'Preso in carico dal corriere', 'registered'],
      ['2023-01-23T10:35:00', 'In preparazione', 'registered'],
      ['2023-01-20T17:50:00', 'In lavorazione', 'registered'],
    ]);
    expect(result.events!.every((event) => !event.time && !event.time_zone && !event.location)).toBe(true);
    // The product stays behind.
    expect(JSON.stringify(result)).not.toContain('MacBook');
  });

  it('keeps the day alone of a delivery without a time, after the other steps of that day', () => {
    const dayAlone = (day: string) => parseUnieuroPage(edited((html) => html.replace(/martedì 24 gennaio 2023 - 15:45/g, day)), ORDER);
    for (const [day, local] of [['martedì 24 gennaio 2023 ', '2023-01-24'], ['lunedì 23 gennaio 2023', '2023-01-23']] as const) {
      const result = dayAlone(day);
      expect(result, day).toMatchObject({ current_stage: 'delivered', last_status_text: 'Consegnato', last_update_local: local });
      expect(result.events!.map((event) => event.description), day)
        .toEqual(['Consegnato', 'Ricevuto dal corriere', 'Preso in carico dal corriere', 'In preparazione', 'In lavorazione']);
    }
  });

  it("reads a line asked by its own number, and the order's lines in their order", () => {
    expect(parseUnieuroPage(fixture('delivered-line'), LINE)).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-07-17T12:00:00' });
    expect(parseUnieuroPage(fixture('delivered-line'), LINE.slice(0, 8))).toMatchObject({ current_stage: 'delivered' });
    const line = fixture('delivered').match(/id="(\d{9})"/)![1]!;
    const second = `${ORDER}2`;
    // A second line, listed first, whose last step is its preparation.
    const twoLines = edited((html) => html.replace('<div class="tab-content">', `<div class="tab-content"><div role="tabpanel" class="tab-pane" id="${second}">`
      + '<span class="status">In preparazione</span><div class="track-timeline-block"><span class="track-title">In preparazione &middot; '
      + '<span>sabato 21 gennaio 2023 - 09:00</span></span></div></div>'));
    expect(parseUnieuroPage(twoLines, ORDER)).toMatchObject({ last_status_text: 'Consegnato' });
    expect(parseUnieuroPage(twoLines, second)).toMatchObject({ current_stage: 'registered', last_update_local: '2023-01-21T09:00:00' });
    expect(() => parseUnieuroPage(twoLines, `${ORDER}3`)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(parseUnieuroPage(twoLines, line)).toMatchObject({ last_status_text: 'Consegnato' });
  });

  it('keeps the status label ahead of the newest step, and an unmapped one as text', () => {
    const held = edited((html) => html.replace('font-weight:600;">Consegnato', 'font-weight:600;">In attesa di disposizioni'));
    expect(parseUnieuroPage(held, ORDER)).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'In attesa di disposizioni' });
    const unknown = edited((html) => html.replaceAll('Consegnato', 'Synthetic status'));
    const result = parseUnieuroPage(unknown, ORDER);
    expect(result).toMatchObject({ last_status_text: 'Synthetic status', last_update_local: '2023-01-24T15:45:00' });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('tells an unknown number, an order without lines, another order and a broken page apart', () => {
    expect(() => parseUnieuroPage(fixture('not-found'), '99999990')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseUnieuroPage(fixture('no-lines'), BARE)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseUnieuroPage(fixture('delivered'), '12345678')).toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'Unieuro answered for another order' }));
    expect(() => parseUnieuroPage('<html><body>Manutenzione</body></html>', ORDER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseUnieuroPage(edited((html) => html.replace('gennaio 2023 - 15:45', 'gennaio 2023 - 25:45')), ORDER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseUnieuroPage('<html><head><title>Just a moment...</title></head></html>', ORDER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('keeps a moved tracker apart from a missing order', async () => {
    const lookup = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(page(body, init))).track({ number: ORDER });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.unieuro.it/' } })).rejects.toMatchObject({ kind: 'transport' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page(fixture('not-found'), { status }));
      await expect(carrier(fetcher).track({ number: ORDER })).rejects.toMatchObject({ kind });
    });

  it('rejects what the tracker cannot be asked, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['1234567', '1234567890', 'SAMPLETRACKING', `${'1'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: ORDER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeUnieuroNumber(`${ORDER.slice(0, 4)} ${ORDER.slice(4)}`)).toBe(ORDER);
  });

  it('sends a read that hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: ORDER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toEqual([60, 120]);
  });

  it('routes an order filed under Unieuro to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => page(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: ORDER, carrier: 'unieuro' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'unieuro', source: 'unieuro', result: { current_stage: 'delivered' } });
  });
});

describe('Unieuro status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(unieuroStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(unieuroStage('Synthetic status')).toBeNull();
    expect(statusMapAnswer({ carrier: 'unieuro', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
