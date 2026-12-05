import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, PAGE } from './adapter.js';
import { keepParcelFields, normalizeMilesNumber, parseMilesReply, readMilesToken } from './parser.js';

const TOKEN = 'SyntheticFormToken0123456789abcdefghijKL';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withBooking = (fields: Record<string, unknown>, top: Record<string, unknown> = {}) =>
  JSON.stringify({ ...reply, ...top, trackings: [{ ...reply.trackings[0], ...fields }] });
// The tracking page's form, as the page carries it, with a synthetic token.
const FORM = `<form onsubmit="tracking.search(this, event)"><input type="hidden" name="_token" value="${TOKEN}">
  <input type="text" class="form-control" name="tracking_ids" value=""><input type="hidden" name="redirect" value=""></form>`;
const SESSION = ['XSRF-TOKEN=synthetic-xsrf; expires=Thu, 01-Jan-2026 00:00:00 GMT; Max-Age=7200; path=/',
  'miles_booking_system_session=synthetic-session; expires=Thu, 01-Jan-2026 00:00:00 GMT; Max-Age=7200; path=/; httponly'];
const html = (body: string, status = 200, cookies: string[] = SESSION) => {
  const headers = new Headers({ 'Content-Type': 'text/html; charset=UTF-8' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(body, { status, headers });
};
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const site = (lookup: () => Response, page: () => Response = () => html(FORM)) =>
  vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).startsWith(PAGE) ? page() : lookup()));

describe('Miles Express', () => {
  it('reads the milestones newest first at their wall clocks, once each, and the stage from the latest status', () => {
    const result = parseMilesReply(found, ' 0000 0000 0001 ');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-03-04T11:52:47', 'Delivered', 'Malta', 'delivered'],
      ['2026-03-04T07:10:00', 'Out for delivery', 'Malta', 'out_for_delivery'],
      ['2026-03-03T08:30:00', 'In transit', 'Italy', 'in_transit'],
      ['2026-03-02T16:40:12', 'Collected', 'Italy', undefined],
      ['2026-03-02T09:15:00', 'Booking created', 'Italy', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-04T11:52:47', expected_delivery: null, destination_country: 'MT' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result).not.toHaveProperty('summary_only');
    expect(result).not.toHaveProperty('canonical_tracking_number');
  });

  it('finds the booking by its air waybill, reads a booking without milestones as its latest status, and an instant with an offset', () => {
    expect(parseMilesReply(found, 'testhawb01')).toMatchObject({ current_stage: 'delivered', canonical_tracking_number: '000000000001' });
    const latest = parseMilesReply(withBooking({ milestones: [], last_booking_status: { ...reply.trackings[0].last_booking_status,
      status: { name: 'Out for delivery' }, created_at: '2026-03-04 07:10:00' } }), '000000000001');
    expect(latest).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery',
      last_update: null, last_update_local: '2026-03-04T07:10:00', summary_only: true, events: [] });
    expect(parseMilesReply(withBooking({ milestones: undefined }), '000000000001')).toMatchObject({ summary_only: true, current_stage: 'delivered' });
    const instant = parseMilesReply(withBooking({ milestones: [{ timestamp: '2026-03-04T10:52:47+01:00', status: 'Delivered', country: 'Malta' }] }),
      '000000000001');
    expect(instant).toMatchObject({ last_update: '2026-03-04T09:52:47.000Z', events: [expect.objectContaining({ time: '2026-03-04T09:52:47.000Z' })] });
    expect(parseMilesReply(withBooking({ milestones: [{ timestamp: '04/03/2026 11:52', status: 'Delivered', country: 'Malta' }] }), '000000000001'))
      .toMatchObject({ last_update_local: '2026-03-04T11:52:00' });
    // A latest status whose wording names no stage leaves the stage to the milestones.
    expect(parseMilesReply(withBooking({ last_booking_status: { status: { name: 'Status updated' } } }), '000000000001'))
      .toMatchObject({ current_stage: 'delivered', last_status_text: 'Status updated' });
  });

  it('reads a row that does not exist as not found, and another number, booking or refusal as inconclusive', () => {
    expect(() => parseMilesReply(missing, 'MXZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMilesReply(missing, 'MXZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMilesReply(found, '000000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMilesReply(JSON.stringify({ ...reply, trackings: [reply.trackings[0], reply.trackings[0]] }), '000000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMilesReply(JSON.stringify({ status: 400, error: { tracking_ids: ['The tracking ids field is required.'] } }), '000000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 200, trackings: [] }), JSON.stringify({ status: 200, trackings: ['x'] }),
      withBooking({ milestones: {} }), withBooking({ milestones: ['x'] }), withBooking({ milestones: [{ timestamp: 'yesterday', status: 'Delivered' }] }),
      withBooking({ milestones: [{ timestamp: '2026-02-30 10:00:00', status: 'Delivered' }] }),
      withBooking({ milestones: [], last_booking_status: null })]) {
      expect(() => parseMilesReply(body, '000000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes one number, upper case and without spaces, and reads the page form token', () => {
    expect(normalizeMilesNumber(' testhawb 01 ')).toBe('TESTHAWB01');
    for (const number of ['000000000001,000000000002', '000000000001;000000000002', 'ABCDEFGH', '12345', '1'.repeat(31)]) {
      expect(() => normalizeMilesNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    expect(readMilesToken(FORM)).toBe(TOKEN);
    expect(readMilesToken('<input name="tracking_ids" value="">')).toBeNull();
  });

  it('opens the tracking page session and posts the number with its form token', async () => {
    const fetcher = site(() => json(found));
    await expect(adapter(environment(fetcher)).track({ number: '0000 0000 0001' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [pageUrl, pageInit] = fetcher.mock.calls[0]! as [string, RequestInit];
    expect(pageUrl).toBe(`${PAGE}?tracking_no=000000000001`);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual' });
    const [url, init] = fetcher.mock.calls[1]! as [string, RequestInit];
    expect(url).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(String(init.body)).toBe(`_token=${TOKEN}&tracking_ids=000000000001&redirect=`);
    const headers = new Headers(init.headers);
    expect(headers.get('cookie')).toBe('XSRF-TOKEN=synthetic-xsrf; miles_booking_system_session=synthetic-session');
    expect(headers.get('x-requested-with')).toBe('XMLHttpRequest');
    await expect(adapter(environment(site(() => json(missing)))).track({ number: 'MXZZ0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(site(() => json(missing)))).recognize!('MXZZ0000000001')).resolves.toEqual({ known: false });
    await expect(adapter(environment(site(() => json(found)))).recognize!('000000000001')).resolves.toMatchObject({ known: true });
  });

  it('reads a rejected session, a throttle, a browser check and another HTTP answer apart, without the session in the error', async () => {
    const track = (fetcher: typeof fetch) => adapter(environment(fetcher)).track({ number: '000000000001' });
    await expect(track(site(() => json(JSON.stringify({ message: 'CSRF token mismatch.' }), 419)))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(site(() => json(found), () => html(FORM, 200, [])))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(track(site(() => json(found), () => html('<html>no form</html>')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(site(() => new Response('', { status: 429 })))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(site(() => json(found), () => html('<title>Just a moment...</title>', 403)))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(site(() => html('<html>Login</html>')))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(site(() => new Response('', { status: 302, headers: { Location: '/login' } })))).rejects.toMatchObject({ kind: 'transport' });
    const failure = await track(site(() => new Response('', { status: 401 }))).catch((error: unknown) => error);
    expect(JSON.stringify(failure)).not.toMatch(/synthetic-session|SyntheticFormToken/);
  });

  it('keeps only the parcel’s own fields of a row, so no other field reaches a result or an error', async () => {
    // Made-up values in every field the adapter does not read, as a row can carry them.
    const extra = { contact_name: 'Made-Up Person', company_name: 'Made-Up Ltd', address_1: '1 Imaginary Street', contact_no: '+00 0000 0001',
      email: 'made.up@example.invalid' };
    const book = [1, 2, 3].map((n) => ({ ...extra, customer_address_id: n, contact_name: `Made-Up Neighbour ${n}`, email: `neighbour${n}@example.invalid` }));
    const row = { ...reply.trackings[0], ...extra, notes: 'made-up note',
      shipper_address: { ...extra, country: { country_id: 1, code: 'IT', name: 'Italy', customer_addresses: book } },
      consignee_address: { ...extra, country: { country_id: 2, code: 'MT', name: 'Malta', customer_addresses: book } },
      last_booking_status: { ...reply.trackings[0].last_booking_status, name: 'Made-Up Receiver', client_name: 'Made-Up Client',
        id_card: 'ID-MADE-UP-0', signature_svg: '<svg>made-up</svg>', status: { status_id: 9, name: 'Delivered', icon: 'made-up-icon' } },
      milestones: reply.trackings[0].milestones.map((milestone: Record<string, unknown>) => ({ ...milestone, user: extra })) };
    const body = JSON.stringify({ ...reply, trackings: [row] });
    const leaked = /made[ .-]?up|neighbour|imaginary|example\.invalid|\+00 0000|customer_address|contact_|company_name|address_1|email|id_card|signature|client_name|notes|icon|user/i;

    const kept = keepParcelFields(row);
    expect(Object.keys(kept).sort()).toEqual(['consignee_address', 'exists', 'hawb', 'last_booking_status', 'miles_ref', 'milestones']);
    expect(kept.consignee_address).toEqual({ country: { code: 'MT' } });
    expect(kept.last_booking_status).toEqual({ created_at: '2026-03-04 11:52:47', status: { name: 'Delivered' } });
    expect(JSON.stringify(kept)).not.toMatch(leaked);

    const result = parseMilesReply(body, '000000000001');
    expect(result).toMatchObject({ current_stage: 'delivered', destination_country: 'MT' });
    expect(JSON.stringify(result)).not.toMatch(leaked);
    const tracked = await adapter(environment(site(() => json(body)))).track({ number: '000000000001' });
    expect(JSON.stringify(tracked)).not.toMatch(leaked);

    // A row the adapter refuses, or one for another booking, fails without any of its fields.
    for (const [refused, number] of [[body, '000000000002'], [JSON.stringify({ ...reply, trackings: [{ ...row, milestones: [{ ...row.milestones[0], timestamp: 'made-up' }] }] }), '000000000001']] as const) {
      const failure = await adapter(environment(site(() => json(refused)))).track({ number }).catch((error: unknown) => error) as Error;
      expect(failure).toBeInstanceOf(Error);
      expect([failure.message, JSON.stringify(failure), String(failure.cause ?? '')].join(' ')).not.toMatch(leaked);
    }
  });
});
