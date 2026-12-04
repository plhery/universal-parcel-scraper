import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HP_MOSTAR_PAGE, hpMostarLookup, HpMostarTracker, normalizeHpMostarNumber, parseHpMostarPage } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
// The public number the found page answers, and the invented one the not-found page answers.
const NUMBER = 'EE647131288BA';
const UNKNOWN = 'RR135724682BA';
const OTHER = 'RR000000014BA';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const form = (number: string) => `<form method="GET"><input type="text" id="track-and-trace-input" name="tntnumber" value="${number}"></form>`;
const table = (...rows: string[][]) => `<table class="table table-striped"><thead><tr><th>RBR</th><th>Vrijeme</th><th>Mjesto</th>`
  + `<th>Opis događaja</th></tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const page = (...parts: string[]) => `<html><body>${form(NUMBER)}${parts.join('')}</body></html>`;

describe('Hrvatska pošta Mostar pages', () => {
  it('reads the item’s rows newest first on their wall clocks, staged by the page’s event names', () => {
    const result = parseHpMostarPage(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage])).toEqual([
      ['2026-09-11T13:55:32', 'Pošiljka uručena na adresi', 'Jablanica', 'delivered'],
      ['2026-09-11T07:35:26', 'Pošiljka u dostavi', 'Jablanica', 'out_for_delivery'],
      ['2026-09-11T07:32:55', 'Prispijeće pošiljke', 'Jablanica', 'in_transit'],
      ['2026-09-11T04:55:47', 'Otprema pošiljke', 'PC MOSTAR BHP', 'in_transit'],
      ['2026-09-11T00:32:50', 'Prispijeće pošiljke', 'PC MOSTAR BHP', 'in_transit'],
      ['2026-09-09T15:53:00', 'Otprema pošiljke', 'Trn', 'in_transit'],
      ['2026-09-09T15:21:20', 'Prijam pošiljke od korisnika', 'Trn', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Pošiljka uručena na adresi', last_update: null, last_update_local: '2026-09-11T13:55:32', expected_delivery: null });
    expect(result.events!.some((event) => 'time' in event)).toBe(false);
  });

  it('stages other wordings by the shared rules, keeps one copy of a repeated row and the page’s order within a second', () => {
    const result = parseHpMostarPage(page(table(['1', '01.03.2026 08:00:00', 'Mostar (88000)', 'Prijam pošiljke od korisnika'],
      ['2', '01.03.2026 08:00:00', 'Mostar (88000)', 'Otprema pošiljke'], ['3', '01.03.2026 08:00:00', 'Mostar (88000)', 'Otprema pošiljke'],
      ['4', '02.03.2026 09:00:00', '', 'Neki novi događaj'])), NUMBER);
    expect(result.events!.map(({ description, location, stage }) => [description, location ?? null, stage ?? null])).toEqual([
      ['Neki novi događaj', null, null], ['Otprema pošiljke', 'Mostar', 'in_transit'], ['Prijam pošiljke od korisnika', 'Mostar', 'accepted']]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Neki novi događaj' });
  });

  it('reads its notice for the number as not found, other notices and other numbers as inconclusive', () => {
    expect(() => parseHpMostarPage(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [missing.replace(`value="${UNKNOWN}"`, `value="${OTHER}"`), missing.replace(`pošiljke ${UNKNOWN},`, `pošiljke ${OTHER},`),
      missing.replace(/Nema podataka[^<]*/, 'Servis trenutno nije dostupan.')]) {
      expect(() => parseHpMostarPage(body, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseHpMostarPage(found, OTHER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads an empty table as without history, block pages as challenges and other pages as schema errors', () => {
    expect(() => parseHpMostarPage(page(table()), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseHpMostarPage('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', page(), page(table(), table()),
      page(table(['1', '09.09.2026 15:21', 'Trn (78252)', 'Otprema pošiljke'])),
      page(table(['1', '31.02.2026 15:21:20', 'Trn (78252)', 'Otprema pošiljke'])),
      page(table(['1', '09.09.2026 15:21:20', 'Trn (78252)', ''])),
      page(table(['1', '09.09.2026 15:21:20', 'Trn (78252)'])),
      page(table(['1', '09.09.2026 15:21:20', 'Trn (78252)', 'Otprema pošiljke']).replace('<th>Mjesto</th>', '<th>Lokacija</th>'))]) {
      expect(() => parseHpMostarPage(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes UPU S10 numbers of any post with a valid check digit', () => {
    expect(normalizeHpMostarNumber(' ee 647 131 288 ba ')).toBe(NUMBER);
    expect(normalizeHpMostarNumber('RR704774654BA')).toBe('RR704774654BA');
    for (const other of ['EE647131289BA', 'EE64713128BA', '647131288', `${NUMBER}1`]) {
      expect(() => normalizeHpMostarNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the post’s names and claims no shape; recognition does not ask it', () => {
    for (const name of ['Hrvatska pošta Mostar', 'HP Mostar', 'Hrvatska pošta d.o.o. Mostar', 'Croatian Post Mostar']) {
      expect(carrierIdFromName(name), name).toBe('hp-mostar');
    }
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'intl-post' });
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('hp-mostar');
    expect(recognitionAskedCarriers(NUMBER)).not.toContain('hp-mostar');
  });
});

describe('Hrvatska pošta Mostar tracker', () => {
  const tracker = (number: string, reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([hpMostarLookup(number), HP_MOSTAR_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new HpMostarTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('opens the page the form opens and reads its answers', async () => {
    expect(hpMostarLookup(NUMBER)).toBe(`https://www.post.ba/servisi/pracenje-posiljke?tntnumber=${NUMBER}`);
    await expect(tracker(NUMBER, html(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(UNKNOWN, html(missing)).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(UNKNOWN, html(missing));
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(NUMBER, html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(NUMBER, html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(NUMBER, html('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(NUMBER, html('', 301)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
