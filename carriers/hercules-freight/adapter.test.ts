import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HERCULES_PAGE, herculesForm } from './adapter.js';
import { herculesNumber, parseHercules } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// The fixtures' PROs are synthetic.
const PRO = '12345678';
const MISSING = '87654321';
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' });
const html = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { 'Content-Type': 'text/html; charset=UTF-8' }, ...init });
// The form's page, which opens the session, then the post's reply.
const replying = (reply: string, init: ResponseInit = {}) => vi.fn<typeof fetch>()
  .mockImplementationOnce(async () => {
    const page = html(fixture('malformed.html').replace(/<div class='alertNote'>[^<]*<br><\/div>/, "<div class='alertNote'></div>"));
    page.headers.append('Set-Cookie', 'ci_session=synthetic0session; path=/; HttpOnly');
    page.headers.append('Set-Cookie', 'sucuri_tracking=elsewhere; path=/');
    return page;
  })
  .mockImplementationOnce(async () => html(reply, init));
// The delivered page with its history cut to the rows from the given note on, another status and strip.
const before = (note: string, status: string, done: number) => {
  let page = fixture('delivered.html').replace(' Delivered </p>', ` ${status} </p>`);
  const rows = [...page.matchAll(/<tr>\s*<td>\d+<\/td>[\s\S]*?<\/tr>/g)].map(match => match[0]);
  const cut = rows.findIndex(row => row.includes(note));
  for (const row of rows.slice(0, cut)) page = page.replace(row, '');
  let seen = 0;
  return page.replace(/<li class="text-center complete">/g, (li) => (++seen <= done ? li : '<li class="text-center">'));
};

describe('Hercules Freight tracker', () => {
  it('accepts an eight-digit PRO and posts the form in the session its page opens', async () => {
    expect(herculesNumber(' 1234-5678 ')).toBe(PRO);
    for (const raw of ['1234567', '123456789', 'PRO12345678']) {
      expect(() => herculesNumber(raw)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = replying(fixture('delivered.html'));
    await carrier(fetcher).track({ number: PRO });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]![0])).toBe(HERCULES_PAGE);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(String(fetcher.mock.calls[1]![0])).toBe(HERCULES_PAGE);
    const post = fetcher.mock.calls[1]![1]!;
    const headers = post.headers as Record<string, string>;
    expect(post).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), body: herculesForm(PRO) });
    expect(headers.Cookie).toBe('ci_session=synthetic0session');
    const boundary = /^multipart\/form-data; boundary=(\S+)$/.exec(headers['Content-Type']!)![1]!;
    const body = String(post.body);
    expect(body.endsWith(`--${boundary}--\r\n`)).toBe(true);
    for (const [name, value] of [['TrackerType', 'Pro Number'], ['TrackerValue', PRO], ['btn_submit', 'Submit']]) {
      expect(body).toContain(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
    }
  });

  it('reads the milestones it knows in Central time, with who received the shipment and without customers, drivers or routes', async () => {
    const result = await carrier(replying(fixture('delivered.html'))).track({ number: PRO });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2025-07-10T11:57:47-05:00', delivered_at: '2025-07-10T11:57:00-05:00', expected_delivery: null,
      signed_by: 'SYNTHETIC RECEIVER',
    });
    expect(result.events).toEqual([
      { time: '2025-07-10T11:57:47-05:00', description: 'Pro Delivered', stage: 'delivered', stage_source: 'carrier_map' },
      { time: '2025-07-10T09:26:52-05:00', description: 'Pro Dispatched for Local Delivery', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { time: '2025-07-10T09:20:56-05:00', description: 'Pro Closed for Local Delivery', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2025-07-09T10:43:06-05:00', description: 'Appt scheduled for Jul 10, 2025 between 10:00AM and 3:00PM' },
      { time: '2025-07-09T07:26:51-05:00', description: 'Manifest status changed to Arrive, destination HS', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2025-07-08T19:34:29-05:00', description: 'Pro loaded on Trailer DA to HS', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2025-07-08T17:39:06-05:00', description: 'Pro on Hold' },
      { time: '2025-07-08T16:05:01-05:00', description: 'PICKUP COMPLETED', stage: 'accepted', stage_source: 'carrier_map' },
      { time: '2025-07-08T15:12:35-05:00', description: 'PICKUP ASSIGNED', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    const text = viewerText(result);
    for (const dropped of ['SYNTHETIC', 'SAMPLE', 'ROUTEA', '4242', '1234', '5678', 'EDI', 'Entered for']) expect(text).not.toContain(dropped);
    expect(parseHercules(fixture('delivered.html').replaceAll('SYNTHETIC RECEIVER', '-'), PRO)).not.toHaveProperty('signed_by');
  });

  it('follows the progress strip before the delivery, with the appointment\'s day as the estimate', () => {
    const out = parseHercules(before('Pro Dispatched for Local Delivery', 'Dispatched from Dallas for Houston', 4), PRO);
    expect(out).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Dispatched from Dallas for Houston',
      last_update: '2025-07-10T09:26:52-05:00', delivered_at: null, expected_delivery: '2025-07-10',
    });
    expect(out.events![0]).toMatchObject({ description: 'Pro Dispatched for Local Delivery' });
    const moving = parseHercules(before('Pro loaded on Trailer', 'Inbound', 2), PRO);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Inbound', expected_delivery: null });
  });

  it('keeps a status without known milestones as a summary', () => {
    const page = fixture('delivered.html').replace(/<tr>\s*<td>\d+<\/td>[\s\S]*?<\/tr>/g, '');
    expect(parseHercules(page, PRO)).toMatchObject({ status: 'delivered', summary_only: true, events: [], last_update: '2025-07-10T11:57:00-05:00' });
  });

  it('reads the milestones and strip steps whole, and leaves appointments without a stage', () => {
    expect(statusMap.stage(null, 'pro delivered')).toBe('delivered');
    expect(statusMap.stage(null, 'pro loaded on trailer da to hs')).toBe('in_transit');
    expect(statusMap.stage(null, 'arrival at destination terminal')).toBe('in_transit');
    expect(statusMap.stage(null, 'dispatched from chicago for seattle')).toBe('in_transit');
    expect(statusMap.stage(null, 'pro on hold')).toBeUndefined();
    expect(statusMap.gapNote!(null, 'pro on hold')).toMatch(/appointment/);
    expect(statusMap.gapNote!(null, 'appt scheduled for jul 10, 2025 between 10:00am and 3:00pm')).toMatch(/appointment/);
    expect(statusMap.gapNote!(null, 'pro delivered')).toBeUndefined();
  });

  it('answers not found only on the tracker\'s own notice for the PRO asked', async () => {
    await expect(carrier(replying(fixture('not-found.html'))).track({ number: MISSING })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(replying(fixture('not-found.html'))).track({ number: PRO })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(carrier(replying(fixture('malformed.html'))).track({ number: PRO })).rejects.toMatchObject({ kind: 'invalid_input' });
    const unanswered = fixture('malformed.html').replace(/<div class='alertNote'>[^<]*<br><\/div>/, "<div class='alertNote'></div>");
    await expect(carrier(replying(unanswered)).track({ number: PRO })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('binds the page to the whole PRO and keeps failure kinds', async () => {
    const another = fixture('delivered.html').replace(`PRO Number&nbsp;${PRO}`, 'PRO Number&nbsp;12345679');
    await expect(carrier(replying(another)).track({ number: PRO })).rejects.toMatchObject({ kind: 'indeterminate' });
    const unnamed = fixture('delivered.html').replace(`PRO Number&nbsp;${PRO}`, 'PRO Number');
    await expect(carrier(replying(unnamed)).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    const badClock = fixture('delivered.html').replace('<td style="min-width: 115px;">07-10-2025 11:57:47</td>', '<td style="min-width: 115px;">2025-07-10 11:57</td>');
    await expect(carrier(replying(badClock)).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    const blank = fixture('delivered.html').replace(/<tr>\s*<td>\d+<\/td>[\s\S]*?<\/tr>/g, '').replaceAll(' Delivered </', '  </')
      .replace(/ complete">/g, '">');
    await expect(carrier(replying(blank)).track({ number: PRO })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    const country = '<html><head><title>Sucuri WebSite Firewall - Access Denied</title></head><body>Access from your Country was disabled</body></html>';
    await expect(carrier(replying(country)).track({ number: PRO })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(carrier(replying('<html><body>Error</body></html>')).track({ number: PRO })).rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(replying('', { status: 503 })).track({ number: PRO })).rejects.not.toMatchObject({ kind: 'not_found' });
  });

  it('recognizes a PRO the tracker holds and declines one it does not', async () => {
    await expect(carrier(replying(fixture('delivered.html'))).recognize!(PRO, {})).resolves.toMatchObject({ known: true });
    await expect(carrier(replying(fixture('not-found.html'))).recognize!(MISSING, {})).resolves.toEqual({ known: false });
  });
});
