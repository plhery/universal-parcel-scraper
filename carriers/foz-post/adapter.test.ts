import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { courierPortalTrackingUrl } from '../logisimple/portal.js';
import { adapter, FozPostTracker } from './adapter.js';
import { FOZ_POST, normalizeFozPostNumber, parseFozPost } from './parser.js';
import { fozPostStage, statusMap } from './status.js';

// Made-up numbers: no Foz Post shipment has been seen found.
const PARCEL = '000000000108';
const UNKNOWN = '000000000116';
const PAGE = `https://fozpost.com/pt/tracking?tracking=${PARCEL}`;

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const replying = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Foz Post tracking page', () => {
  it('asks Foz Post’s Portuguese tracking page for the whole number', async () => {
    const fetcher = replying(() => html(text('delivered.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    await expect(new FozPostTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 0000 0000 0108 ', { budgetMs: 1000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(PAGE);
    expect(courierPortalTrackingUrl(FOZ_POST, PARCEL)).toBe(PAGE);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Accept-Language': 'pt-PT,pt' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'foz-post', step: 'direct', outcome: 'ok' }));
  });

  it('reads the portal’s shipment card newest first on wall clocks, staged by the shared wording rules', () => {
    const result = parseFozPost(text('delivered.html'), PARCEL);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Entregue', signed_by: 'SYNTHETIC RECEIVER', last_update: null, last_update_local: '2026-04-08T16:12:00' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-04-08T16:12:00', 'Entregue', 'Vale Sintético', 'delivered'],
      ['2026-04-08T09:05:00', 'Em distribuição', 'Vale Sintético', 'out_for_delivery'],
      ['2026-04-07T21:40:00', 'Em transporte', 'Monte Fictício', 'in_transit'],
      ['2026-04-07T18:02:00', 'Recolhido', undefined, null],
      ['2026-04-07T11:30:00', 'Aceite', undefined, 'accepted'],
      ['2026-04-07T10:47:00', 'Pendente', 'Monte Fictício', null],
    ]);
    expect(result.events!.every((event) => event.time === undefined && (!event.stage || event.stage_source === 'wording:language'))).toBe(true);
    // Neither the proof of delivery's button, the warehouses' codes and contacts nor the sender's reference is kept.
    expect(JSON.stringify(result)).not.toMatch(/Recebido|example\.pt|200 000 000|01\]|SAMPLE-|Consultar/);
  });

  it('drops the estimate once the parcel is delivered, and keeps its day while the parcel is to come', () => {
    expect(parseFozPost(text('delivered.html'), PARCEL).expected_delivery).toBeNull();
    // The page without its delivered scan: the parcel is still to come.
    const coming = text('delivered.html').replace(/<tr>\s*<td>2026-04-08<\/td>\s*<td>16:12<\/td>[\s\S]*?<\/tr>/, '');
    expect(parseFozPost(coming, PARCEL)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-04-08' });
  });

  it('stages a state by its name, else by its explanation, and leaves one neither reads unstaged', () => {
    expect(fozPostStage('Entregue', '')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(fozPostStage('Sample state', 'O pedido foi devolvido ao remetente.')).toEqual({ stage: 'returned', source: 'wording:language' });
    expect(fozPostStage('Pendente', 'O envio ou recolha foi solicitada pelo remetente.')).toBeNull();
    expect(fozPostStage('', '')).toBeNull();
    // No state name of the carrier's own is known.
    expect(statusMap.stage(null, 'entregue')).toBeUndefined();
  });

  it('reads the no-match notice as not found only for the whole number asked', async () => {
    expect(() => parseFozPost(text('not-found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    await expect(carrier(replying(() => html(text('not-found.html')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    // A notice or a card for another number leaves the answer open.
    expect(() => parseFozPost(text('not-found.html'), PARCEL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFozPost(text('delivered.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps a bot check, a refusal, a rate limit and a moved route apart from an unknown number', async () => {
    const lookup = (response: () => Response) => carrier(replying(response)).track({ number: PARCEL });
    await expect(lookup(() => html('<html><head><title>Just a moment...</title></head><body></body></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => new Response('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(() => html('', { status: 302, headers: { Location: 'https://fozpost.com/pt' } }))).rejects.toMatchObject({ kind: 'transport', status: 302 });
    await expect(lookup(() => html('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('refuses what is no twelve-digit code without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [PARCEL.slice(1), `${PARCEL}0`, `A${PARCEL.slice(1)}`, `${PARCEL},${UNKNOWN}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeFozPostNumber('0000-0000-0108')).toBe(PARCEL);
  });
});
