import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseRomfourPage, romfourWallClock } from './parser.js';
import { romfourStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// A made-up AWB, in the fixtures in place of the public sample's.
const NUMBER = 'RFTEST0042';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=UTF-8' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (body: string, init?: ResponseInit) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))));

describe('Romfour', () => {
  it('takes the courier\'s names and reads the AWB out of a link to its tracker', () => {
    for (const name of ['Romfour', 'Romfour Tur']) expect(carrierIdFromName(name), name).toBe('romfour');
    expect(parseTrackingInput(`https://romfour.com/urmarire-colet?awb=${NUMBER}`)).toMatchObject({ trackingNumber: NUMBER, carrier: 'romfour' });
  });

  it('asks the tracker for the whole AWB and reads the history on wall clocks, newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('found.html')));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.redirect]))
      .toEqual([[`https://romfour.com/urmarire-colet?awb=${NUMBER}`, 'manual']]);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'În așteptare', last_update: null, last_update_local: '2026-08-23T08:55:00' });
    expect(result.events).toEqual([
      { local_time: '2026-08-23T08:55:00', description: 'În așteptare' },
      { local_time: '2026-08-17T13:01:00', description: 'Înregistrată', stage: 'registered', stage_source: 'carrier_map' },
    ]);
  });

  it('reads the message naming the AWB as not found, and the one refusing it as invalid', async () => {
    await expect(answering(fixture('not-found.html')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(answering(fixture('not-found.html')).recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(answering(fixture('invalid.html')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'invalid_input' });
  });

  it('keeps a reply for another AWB, another page, a cut page and a refused request apart from not found', async () => {
    const other = fixture('not-found.html').replaceAll(NUMBER, 'RFTEST0043');
    await expect(answering(other).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const otherCard = fixture('found.html').replace(`<span>${NUMBER}</span>`, '<span>RFTEST0043</span>');
    await expect(answering(otherCard).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const notice = fixture('not-found.html').replace(/Nu am găsit niciun colet/u, 'Sistemul este în mentenanță');
    await expect(answering(notice).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(answering('<html><body><h1>Romfour</h1></body></html>').track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(answering(fixture('found.html').slice(0, 1500)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(answering('<html><head><title>Just a moment...</title></head><body></body></html>').track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(answering('', { status: 403 }).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(answering('', { status: 429 }).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answering('', { status: 404 }).track({ number: NUMBER }, { budgetMs: 2_000 })).rejects.not.toMatchObject({ kind: 'not_found' });
    await expect(answering('', { status: 302, headers: { Location: 'https://romfour.com/' } }).track({ number: NUMBER }, { budgetMs: 2_000 }))
      .rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('lists a parcel without rows as known without a history, and refuses an invalid row time', () => {
    const empty = fixture('found.html').replace(/<ul class="rf-istoric">[\s\S]*?<\/ul>/, '<ul class="rf-istoric"></ul>');
    expect(() => parseRomfourPage(empty, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    expect(romfourWallClock('01.12.2026, ora 09:05')).toBe('2026-12-01T09:05:00');
    for (const text of ['31.02.2026, ora 10:00', '01.12.2026 09:05', '01.12.2026, ora 24:00']) {
      expect(() => romfourWallClock(text), text).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages the statuses it records and keeps the wait as a notice that moves nothing', () => {
    for (const entry of statuses.entries as { wording: string; stage?: string }[]) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      if (!entry.stage) expect(statusGapNote(statusMap, null, normalizeStatusWording(entry.wording)), entry.wording).toBeDefined();
    }
    expect(romfourStage('Inregistrata')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(romfourStage('In asteptare')).toBeNull();
    expect(romfourStage('Synthetic note')).toBeNull();
    expect(statusMapAnswer({ carrier: 'romfour', description: 'Înregistrată' })).toEqual({ kind: 'mapped', stage: 'registered' });
  });

  it('sends nothing for an AWB the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(17), 'RF#0042']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
