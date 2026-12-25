import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, albatomiPageUrl } from './adapter.js';
import { readAlbatomiPage } from './parser.js';

const UNKNOWN = 'ZZ9837465012738';
const missing = readFileSync(new URL('./fixtures/not-found.html', import.meta.url), 'utf8');
const NOTICE = 'AWB-ul nu a fost găsit. Verifică numărul și încearcă din nou.';
const ALERT = /<div role="alert">.*?<\/template><\/p><\/div><\/div>/su;
const kind = (value: string) => expect.objectContaining({ kind: value });
const site = (body: string, status = 200) => vi.fn<typeof fetch>().mockImplementation(async () => new Response(body,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Albatomi', () => {
  it('reads the page’s notice for the AWB asked as not found', () => {
    expect(() => readAlbatomiPage(missing, ' zz98 3746 5012 738 ')).toThrow(kind('not_found'));
    // The page of another number says nothing of this one.
    expect(() => readAlbatomiPage(missing, 'TEST0000000001')).toThrow(kind('indeterminate'));
    expect(() => readAlbatomiPage(missing.replace(NOTICE, 'Nu am putut căuta coletul.'), UNKNOWN)).toThrow(kind('indeterminate'));
  });

  it('never reads the legend of steps as a parcel’s status, and leaves a page it does not know unread', () => {
    const other = missing.replace(ALERT, '');
    expect(other).toContain('<h3>Livrat</h3>');
    expect(other).not.toContain(NOTICE);
    expect(() => readAlbatomiPage(other, UNKNOWN)).toThrow(kind('schema'));
    expect(() => readAlbatomiPage('<html><body>Mentenanță</body></html>', UNKNOWN)).toThrow(kind('schema'));
    expect(() => readAlbatomiPage('<title>Just a moment...</title>', UNKNOWN)).toThrow(kind('challenge'));
  });

  it('opens the address the page’s form opens, once', async () => {
    const fetcher = site(missing);
    await expect(tracker(fetcher).track({ number: 'zz98 3746 5012 738' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://albatomi.ro/tracking?awb=ZZ9837465012738']);
    expect(albatomiPageUrl(UNKNOWN)).toBe('https://albatomi.ro/tracking?awb=ZZ9837465012738');
    await expect(tracker(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('refuses what is no AWB without a request, and takes another HTTP answer for an unavailable tracker', async () => {
    const fetcher = site(missing);
    for (const number of ['TEST;0001', 'ABCDEFGH', 'TST01', 'T'.repeat(40) + '1']) {
      await expect(tracker(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    await expect(tracker(site('', 429)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [301, 404]) {
      await expect(tracker(site('', status)).track({ number: UNKNOWN }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
