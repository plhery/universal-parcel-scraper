import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, SCS_EXPRESS_TRACKER, ScsExpressTracker, scsExpressForm } from './adapter.js';
import { normalizeScsExpressNumber, parseScsExpress } from './parser.js';
import { SCS_EXPRESS_MAP, scsExpressStage } from './status.js';

// Made-up numbers: the synthetic job, and the one the tracker answered as unknown.
const NUMBER = 'SCS9900000033';
const UNKNOWN = 'SCS9900000017';
type Name = 'delivered' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const changed = (from: string, to: string) => { const page = raw('delivered'); expect(page).toContain(from); return page.replace(from, to); };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html' }, ...init });

describe('SCS Express numbers', () => {
  it('takes the company’s names and claims no shape', () => {
    for (const name of ['SCS Express', 'SCSExpress']) expect(carrierIdFromName(name), name).toBe('scs-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('scs-express');
  });
});

describe('SCS Express tracking', () => {
  it('posts the site’s tracking form for the whole number over HTTPS, without a session or a referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new ScsExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' scs-9900 000033 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(SCS_EXPRESS_TRACKER);
    expect(new URL(String(url)).protocol).toBe('https:');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ time: '', AWBNo: NUMBER, language: 'big5', Submit: 'Track' });
    expect(String(init!.body)).toBe(scsExpressForm(NUMBER).toString());
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('referer');
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'scs-express', step: 'direct', outcome: 'ok' }));
  });

  it('reads the job’s scans newest first on their wall clocks, staged by the shared wording rules', () => {
    const result = parseScsExpress(raw('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'DELIVERED', last_update: null, last_update_local: '2026-11-06T14:32:00', expected_delivery: null });
    expect(result.events!.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-11-06T14:32:00', 'LONDON', 'DELIVERED', 'delivered'],
      ['2026-11-06T07:48:00', 'LONDON', 'OUT FOR DELIVERY', 'out_for_delivery'],
      ['2026-11-05T21:20:00', 'LONDON', 'CUSTOMS CLEARED', 'in_transit'],
      ['2026-11-05T11:05:00', 'LONDON', 'ARRIVED AT DESTINATION', 'in_transit'],
      ['2026-11-04T02:30:00', 'SCS HKG', 'CHECK OUT TO LHR', undefined],
      ['2026-11-03T18:40:00', 'SCS HKG', 'ARRIVED AT SCS HKG', 'in_transit'],
      ['2026-11-03T09:15:00', 'SCS HKG', 'SHIPMENT PICKED UP', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // Whoever signed is never read.
    expect(JSON.stringify(result)).not.toMatch(/SYNSIGNER|SIGNED BY/);
  });

  it('reads only the job whose number is the whole number asked', () => {
    expect(() => parseScsExpress(raw('delivered'), 'SCS990000003')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseScsExpress(changed('JOBNO: SCS9900000033', 'JOBNO: SCS9900000041'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const page = raw('delivered');
    const job = page.slice(page.indexOf('<table width="100%" border="1"'), page.indexOf('</table>\r\n\t\t\t\t<br>') + 8);
    expect(() => parseScsExpress(page.replace(job, `${job}${job}`), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseScsExpress(changed('JOBNO: SCS9900000033', 'JOBNO: scs 9900000033'), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('puts the page’s later row first on equal clocks, and stages by the newest scan the rules read', () => {
    const page = changed('DELIVERED - SIGNED BY SYNSIGNER', 'CHECK OUT TO LHR').replace('6/11/2026</td>\r\n\t\t\t\t\t\t\t\t\t<td width="10%" valign="top">1432', '6/11/2026</td>\r\n\t\t\t\t\t\t\t\t\t<td width="10%" valign="top">0748');
    const result = parseScsExpress(page, NUMBER);
    expect(result.events![0]).toMatchObject({ local_time: '2026-11-06T07:48:00', description: 'CHECK OUT TO LHR' });
    expect(result).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseScsExpress(raw('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseScsExpress('Error!', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseScsExpress('<html><body>Maintenance</body></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseScsExpress(raw('not-found').replace('No Record', 'Database busy'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const header = raw('delivered').indexOf('<td width="20%" style="color:#990066">DATE</td>');
    const empty = raw('delivered').slice(0, raw('delivered').indexOf('<tr>', header + 200)) + '</table></td></tr></table></td></tr></table></body></html>';
    expect(() => parseScsExpress(empty, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseScsExpress(changed('>6/11/2026<', '>31/11/2026<'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseScsExpress(changed('>1432<', '>2460<'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseScsExpress(changed('<td width="50%">OUT FOR DELIVERY</td>', ''), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new ScsExpressTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/index.php' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(raw('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the tracker', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new ScsExpressTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new ScsExpressTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeScsExpressNumber('scs-9900-0000-33')).toBe(NUMBER);
    for (const number of ['SCS99', 'SCSEXPRESS', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(31)]) {
      expect(() => normalizeScsExpressNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ScsExpressTracker({ fetcher }).fetch('XW')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'scs-express', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('holds no wording of its own', () => {
    expect(SCS_EXPRESS_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(SCS_EXPRESS_MAP.gaps).toEqual([]);
    expect(scsExpressStage('DELIVERED')).toEqual({ stage: 'delivered', source: 'wording:language' });
  });
});
