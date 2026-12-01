import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { pegasusResultUrl, pegasusSearchUrl } from '../tas-courier/pegasus.js';
import { adapter, TENANT } from './adapter.js';
import catalog from './carrier.json' with { type: 'json' };

// A made-up voucher in the software's letters and digits.
const NUMBER = 'PGTEST0007';
const SESSION = 'PHPSESSID=syntheticsession00000000000000';
// TAS Courier's lists on the same software, with this courier's column titles and the voucher given.
const list = (name: string, voucher = NUMBER) => readFileSync(new URL(`../tas-courier/fixtures/${name}`, import.meta.url), 'utf8')
  .replace(/V-\d+/g, voucher)
  .replaceAll('>Voucher<', `>${TENANT.columns.voucher}<`).replaceAll('title="Voucher"', `title="${TENANT.columns.voucher}"`)
  .replaceAll('>Κατάσταση<', `>${TENANT.columns.status}<`).replaceAll('title="Κατάσταση"', `title="${TENANT.columns.status}"`);
const reply = (body: string, cookies: string[] = []) =>
  new Response(body, { headers: [['Content-Type', 'text/html; charset=utf-8'], ...cookies.map((cookie): [string, string] => ['Set-Cookie', cookie])] });
// The search page opens the session; the list answers in it.
const site = (body: string) => vi.fn<typeof fetch>(async (input) => String(input).startsWith(pegasusSearchUrl(TENANT))
  ? reply('<form name="listSearchVoucher"></form>', [`${SESSION}; path=/`]) : reply(body));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Athens One Courier', () => {
  it('claims no shape and reads the voucher out of a link to its search', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('athens-one-courier');
    expect(parseTrackingInput(catalog.portal.url.replace('{trackingNumber}', NUMBER))).toMatchObject({ trackingNumber: NUMBER, carrier: 'athens-one-courier' });
  });

  it('opens its own voucher search, then reads the list in its session on Athens wall clocks', async () => {
    const fetcher = site(list('delivered.html'));
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2022-07-18T14:30:00' });
    expect(result.events).toHaveLength(3);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), (init?.headers as Record<string, string>).Cookie])).toEqual([
      [`${pegasusSearchUrl(TENANT)}?pcode=SEARCHVOUCHER&r18p01=${NUMBER}`, undefined],
      [`${pegasusResultUrl(TENANT)}?add_event=1&r18p01=${NUMBER}&having=1`, SESSION],
    ]);
  });

  it('reads the empty list as inconclusive and a row for another voucher as indeterminate', async () => {
    await expect(adapter(environment(site(list('not-found.html')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(adapter(environment(site(list('delivered.html', 'PGTEST0099')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'Athens One Courier answered for another voucher' });
  });

  it('sends nothing for a number the search cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(13)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
