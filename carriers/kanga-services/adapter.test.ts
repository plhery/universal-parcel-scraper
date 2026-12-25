import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { pegasusResultUrl, pegasusSearchUrl } from '../tas-courier/pegasus.js';
import { adapter, TENANT } from './adapter.js';
import catalog from './carrier.json' with { type: 'json' };
import { kangaStage, statusMap } from './status.js';

// A made-up voucher in the software's letters and digits.
const NUMBER = 'PGTEST0010';
const SESSION = 'PHPSESSID=syntheticsessionabcdef';
const missing = readFileSync(new URL('./fixtures/not-found.html', import.meta.url), 'utf8');
// TAS Courier's delivered list on the same software, with the voucher given and Kanga's wordings in its statuses.
const delivered = (voucher = NUMBER, statuses: readonly [string, string] = ['ΑΦΙΞΗ ΣΕ ΚΑΤΑΣΤΗΜΑ ACS', 'ΟΛΟΚΛΗΡΩΣΗ ΠΑΡΑΔΟΣΗΣ ACS']) =>
  readFileSync(new URL('../tas-courier/fixtures/delivered.html', import.meta.url), 'utf8')
    .replace(/V-\d+/g, voucher)
    .replaceAll('Έγινε Ανάθεση σε Οδηγό Αττικής', statuses[0])
    .replaceAll('Έγινε Παράδοση Στον Παραλήπτη', statuses[1]);
const reply = (body: string, cookies: string[] = []) =>
  new Response(body, { headers: [['Content-Type', 'text/html; charset=utf-8'], ...cookies.map((cookie): [string, string] => ['Set-Cookie', cookie])] });
// The search page opens the session; the list answers in it.
const site = (body: string) => vi.fn<typeof fetch>(async (input) => String(input).startsWith(pegasusSearchUrl(TENANT))
  ? reply('<form name="listSearchVoucher"></form>', [`${SESSION}; path=/; secure; SameSite=None`]) : reply(body));
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Kanga Services', () => {
  it('takes its names, claims no shape and reads the voucher out of a link to its search', () => {
    for (const name of ['Kanga Services', 'Kanga Couriers', 'Kanga Services Couriers']) expect(carrierIdFromName(name), name).toBe('kanga-services');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('kanga-services');
    expect(parseTrackingInput(catalog.portal.url.replace('{trackingNumber}', NUMBER))).toMatchObject({ trackingNumber: NUMBER, carrier: 'kanga-services' });
  });

  it('opens its own voucher search, then reads the list in its session on Athens wall clocks', async () => {
    const fetcher = site(delivered());
    const result = await adapter(environment(fetcher)).track({ number: ` ${NUMBER.toLowerCase()} ` });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'ΟΛΟΚΛΗΡΩΣΗ ΠΑΡΑΔΟΣΗΣ ACS', last_update: null, last_update_local: '2022-07-18T14:30:00' });
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2022-07-18T14:30:00', 'ΟΛΟΚΛΗΡΩΣΗ ΠΑΡΑΔΟΣΗΣ ACS', 'delivered'],
      ['2022-07-16T15:59:00', 'ΑΦΙΞΗ ΣΕ ΚΑΤΑΣΤΗΜΑ ACS', 'in_transit'],
      ['2022-07-15T07:39:00', 'Εκκρεμεί Προς Παραλαβή', 'registered'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), (init?.headers as Record<string, string>).Cookie])).toEqual([
      [`${pegasusSearchUrl(TENANT)}?pcode=SEARCHVOUCHER&r18p01=${NUMBER}`, undefined],
      [`${pegasusResultUrl(TENANT)}?add_event=1&r18p01=${NUMBER}&having=1`, SESSION],
    ]);
    expect(pegasusSearchUrl(TENANT)).toBe('https://web.kanga.gr/pegasus/courier04/search00.php');
  });

  it('names the sender and, once delivered, who delivered from its list\'s columns', async () => {
    for (const title of ['Αποστολέας', 'Υπεύθυνος παράδοσης']) expect(missing).toContain(title);
    const page = (statuses?: readonly [string, string]) => delivered(NUMBER, statuses).replace('title="Παραλήπτης"><span>ΠΑΡΑΛΗΠΤΗΣ **********', 'title="Αποστολέας"><span>ΑΠΟΣΤΟΛΕΑΣ ΑΕ');
    const result = await adapter(environment(site(page()))).track({ number: NUMBER });
    expect(result).toMatchObject({ sender_name: 'ΑΠΟΣΤΟΛΕΑΣ ΑΕ', courier_name: 'ΟΔΗΓΟΣ' });
    expect(result).not.toHaveProperty('receiver_name');
    expect(viewerText(result)).not.toContain('ΟΔΗΓΟΣ');
    const waiting = await adapter(environment(site(page(['ΑΦΙΞΗ ΣΕ ΚΑΤΑΣΤΗΜΑ ACS', 'ΑΡΝΗΣΗ ΠΑΡΑΛΑΒΗΣ'])))).track({ number: NUMBER });
    expect(waiting).toMatchObject({ current_stage: 'exception' });
    expect(waiting).not.toHaveProperty('courier_name');
  });

  it('stages its wordings by its map and keeps the stage before a note', async () => {
    expect(kangaStage('ΑΡΝΗΣΗ ΠΑΡΑΛΑΒΗΣ')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(kangaStage(' Κατανομη  σε courier acs ')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(kangaStage('ΔΥΣΠΡΟΣΙΤΗ ΠΕΡΙΟΧΗ ACS')).toBeNull();
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['ΕΝΤΟΛΗ ΠΑΡΑΛΑΒΗΣ ΑΠΟ ΓΡΑΦΕΙΟ ACS', 'ΔΥΣΠΡΟΣΙΤΗ ΠΕΡΙΟΧΗ ACS'].map(normalizeStatusWording));
    const result = await adapter(environment(site(delivered(NUMBER, ['ΚΑΤΑΝΟΜΗ ΣΕ COURIER ACS', 'ΔΥΣΠΡΟΣΙΤΗ ΠΕΡΙΟΧΗ ACS'])))).track({ number: NUMBER });
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'ΔΥΣΠΡΟΣΙΤΗ ΠΕΡΙΟΧΗ ACS' });
  });

  it('reads its empty list as inconclusive and a row for another voucher as indeterminate', async () => {
    await expect(adapter(environment(site(missing))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(adapter(environment(site(delivered('PGTEST0099')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'Kanga Services answered for another voucher' });
  });

  it('reads blocked, refused and changed answers', async () => {
    await expect(adapter(environment(site('<html><title>Just a moment...</title></html>'))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(site('<html><body>404 Error Page not Found</body></html>'))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_rejected' });
    await expect(adapter(environment(site('<form id="voucher_browse_list"><td class="browse_title">Αρ.</td></form>'))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'schema' });
  });

  it('sends nothing for a number the search cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.repeat(13), `${NUMBER},${NUMBER}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
