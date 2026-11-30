import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { courierPortalTrackingUrl } from '../logisimple/portal.js';
import { adapter, ClassPackageTracker } from './adapter.js';
import { CLASS_PACKAGE, normalizeClassPackageNumber, parseClassPackage } from './parser.js';
import { classPackageStage, statusMap } from './status.js';

// Made-up numbers: no Class Package shipment has been seen found.
const PARCEL = '000000000504';
const UNKNOWN = '000000000512';
const PAGE = `https://classpackage.pt/pt/tracking?tracking=${PARCEL}`;

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Class Package tracking page', () => {
  it('asks Class Package’s Portuguese tracking page for the whole number', async () => {
    const fetcher = replying(() => html(text('in-transit.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new ClassPackageTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 0000 0000 0504 ', { budgetMs: 1000 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(PAGE);
    expect(courierPortalTrackingUrl(CLASS_PACKAGE, PARCEL)).toBe(PAGE);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Accept-Language': 'pt-PT,pt' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'class-package', step: 'direct', outcome: 'ok' }));
  });

  it('reads the portal’s shipment card newest first on wall clocks, staged by the shared wording rules', () => {
    const result = parseClassPackage(text('in-transit.html'), PARCEL);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'wording:language',
      last_status_text: 'Em transporte', last_update: null, last_update_local: '2026-08-20T10:05:00' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-08-20T10:05:00', 'Em transporte', 'Cais Inventado', 'in_transit'],
      ['2026-08-19T18:30:00', 'Recolhido', 'Cais Inventado', null],
      ['2026-08-19T14:00:00', 'Em recolha', undefined, null],
      ['2026-08-19T09:12:00', 'Aceite', undefined, 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && (!event.stage || event.stage_source === 'wording:language'))).toBe(true);
    // Neither the proof of delivery's recipient, the warehouses' codes and contacts nor the sender's reference is kept.
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC RECEIVER|Recebido|example\.pt|200 000 000|01\]|SAMPLE-|Consultar/);
  });

  it('keeps the estimate’s day while the parcel is to come, but not a day before its newest scan', () => {
    expect(parseClassPackage(text('in-transit.html'), PARCEL).expected_delivery).toBe('2026-08-21');
    const early = text('in-transit.html').replace('2026-08-21 até', '2026-01-02 até');
    expect(parseClassPackage(early, PARCEL).expected_delivery).toBeNull();
  });

  it('stages a state by its name, else by its explanation, and leaves one neither reads unstaged', () => {
    expect(classPackageStage('Entregue', '')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(classPackageStage('Sample state', 'O pedido foi devolvido ao remetente.')).toEqual({ stage: 'returned', source: 'wording:language' });
    expect(classPackageStage('Pendente', 'O envio ou recolha foi solicitada pelo remetente.')).toBeNull();
    expect(classPackageStage('', '')).toBeNull();
    // No state name of the carrier's own is known.
    expect(statusMap.stage(null, 'entregue')).toBeUndefined();
  });

  it('reads the no-match notice as not found only for the whole number asked', async () => {
    expect(() => parseClassPackage(text('not-found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(replying(() => html(text('not-found.html')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    // A notice or a card for another number leaves the answer open.
    expect(() => parseClassPackage(text('not-found.html'), PARCEL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseClassPackage(text('in-transit.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps a bot check, a refusal, a rate limit and a moved route apart from an unknown number', async () => {
    const lookup = (response: () => Response) => carrier(replying(response)).track({ number: PARCEL });
    await expect(lookup(() => html('<html><head><title>Just a moment...</title></head><body></body></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => new Response('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'https://classpackage.pt/pt' } }))).rejects.toMatchObject({ kind: 'transport', status: 302 });
    await expect(lookup(() => html('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('refuses what is no twelve-digit code without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [PARCEL.slice(1), `${PARCEL}0`, `A${PARCEL.slice(1)}`, `${PARCEL},${UNKNOWN}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeClassPackageNumber('0000-0000-0504')).toBe(PARCEL);
  });
});
