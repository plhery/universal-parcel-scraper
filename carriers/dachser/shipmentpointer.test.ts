import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adapter } from './adapter.js';
import { dachserSscc, parseShipmentpointer, shipmentpointerUrl } from './shipmentpointer.js';
import { pointerStage, statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const SSCC = '00359999999999999997';
const page = (name: string): string => readFileSync(new URL(`./fixtures/shipmentpointer-${name}.html`, import.meta.url), 'utf8');
const delivered = page('delivered');

afterEach(() => vi.restoreAllMocks());

/** Answers the link with the script's form first, then with `html` once the form was posted on the same session. */
function site(html: string) {
  const calls: Array<{ url: string; method: string; cookie: string | null; body: string }> = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const cookie = new Headers(init?.headers).get('cookie');
    calls.push({ url: String(input), method: init?.method ?? 'GET', cookie, body: String(init?.body ?? '') });
    if (init?.method === 'POST') return new Response(null, { status: 302, headers: { Location: './../?1' } });
    if (!cookie) return new Response(page('start'), { headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Set-Cookie': 'JSESSIONID=made-up.node1; Path=/shpdl; HttpOnly' } });
    return new Response(html, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
  });
  return { calls, tracker: adapter({ fetcher } as never) };
}

describe('Dachser shipmentpointer', () => {
  it('reads an SSCC with or without its 00, and nothing else', () => {
    expect(dachserSscc('(00) 3 5999999 999999999 7')).toBe(SSCC);
    expect(dachserSscc(SSCC.slice(2))).toBe(SSCC);
    expect(dachserSscc('00359999999999999998')).toBeNull();
    expect(dachserSscc('9019999999986')).toBeNull();
    expect(dachserSscc([SSCC])).toBeNull();
  });

  it('answers the page\'s own form, then reads the consignment on the same session', async () => {
    const { calls, tracker } = site(delivered);
    const result = await tracker.track({ number: SSCC.slice(2) }, {});
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${shipmentpointerUrl(SSCC)}`,
      'POST https://elogistics.dachser.com/shpdl/wicket/page?1-1.-postback-postback',
      `GET ${shipmentpointerUrl(SSCC)}`,
    ]);
    expect(calls[1]!.body).toContain('navigatorCookieEnabled=true');
    expect(calls[2]!.cookie).toBe('JSESSIONID=made-up.node1');
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: '2026-12-04T10:52:00+01:00',
      delivered_at: '2026-12-04T10:52:00+01:00', timezone: 'Europe/Paris', summary_only: true, signed_by: 'EXAMPLE SIGNER',
      weight_kg: 1163.5, shipment_number: '99900000001',
    });
    expect(result.events).toEqual([{ time: '2026-12-04T10:52:00+01:00', location: 'Angers, France', description: 'Delivered', stage: 'delivered', provider_code: 'delivered' }]);
    expect(JSON.stringify(result)).not.toContain('49***');
    expect(viewerText(result)).not.toContain('EXAMPLE SIGNER');
  });

  it('knows an unknown SSCC from a changed page', async () => {
    await expect(site(page('not-found')).tracker.track({ number: SSCC }, {})).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(site('<html><body><h1>Maintenance</h1></body></html>').tracker.track({ number: SSCC }, {})).rejects.toMatchObject({ name: 'SchemaError' });
    await expect(site(page('start')).tracker.track({ number: SSCC }, {})).rejects.toMatchObject({ name: 'IndeterminateError' });
    expect(() => parseShipmentpointer(delivered.replace('04.12.2026 10:52', '12/4/26 10:52 AM'))).toThrow('changed its date format');
  });

  it('is recognized by a known SSCC alone, and any other number still needs the link', async () => {
    await expect(site(delivered).tracker.recognize!(SSCC, {})).resolves.toMatchObject({ known: true });
    await expect(site(page('not-found')).tracker.recognize!(SSCC, {})).resolves.toMatchObject({ known: false });
    const { calls, tracker } = site(delivered);
    await expect(tracker.recognize!('9019999999986', {})).resolves.toMatchObject({ known: false });
    await expect(tracker.track({ number: '9019999999986' }, {})).rejects.toMatchObject({ kind: 'input_required' });
    expect(calls).toEqual([]);
  });

  it('reads the status from its icon, and names a signer only for a delivery', () => {
    const moving = delivered.replace('/img/delivered-ver-1700000000000.png', '/img/not_delivered-ver-1700000000000.png').replaceAll('>Delivered<', '>Not delivered<')
      .replace('Dachser Angers (Angers, France)', 'LOGRONO (DACHSER, Logrono)');
    const result = parseShipmentpointer(moving);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', timezone: 'Europe/Berlin' });
    expect(result.events).toMatchObject([{ location: 'Logrono', stage: 'exception' }]);
    expect(result).not.toHaveProperty('signed_by');
    expect(result).not.toHaveProperty('delivered_at');
    expect(['in_distribution', 'inbound', 'outbound', 'cancelled'].map((icon) => pointerStage(icon, ''))).toEqual(['out_for_delivery', 'in_transit', 'in_transit', 'exception']);
    expect(pointerStage('', 'Delivered')).toBe('delivered');
    expect(pointerStage('', 'No status available')).toBe('registered');
    expect(statusMap.stage('not_delivered', 'Not delivered')).toBe('exception');
  });
});
