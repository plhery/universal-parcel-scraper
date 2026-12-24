import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { normalizePackManNumber } from './number.js';
import statuses from './statuses.json' with { type: 'json' };
import asapStatuses from '../asap-couriers/statuses.json' with { type: 'json' };

const DELIVERED = 'A-00000017';
const UNKNOWN = 'A-00000031';

// ASAP Couriers' replies: its not-found page, a synthetic card, and a public sample's stored events with invented people.
const asap = (name: string) => readFileSync(new URL(`../asap-couriers/fixtures/${name}`, import.meta.url), 'utf8');
const NOT_FOUND = asap('not-found.html');
const FOUND = asap('found.html').replaceAll('AS00000001', DELIVERED);
const STORED = asap('events-stored.json');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const json = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const found = () => vi.fn<typeof fetch>().mockImplementationOnce(async () => html(FOUND)).mockImplementationOnce(async () => json(STORED));

describe('Pack-Man on ASAP Couriers’ tracker', () => {
  it('asks the tracker for the voucher with its hyphen, then for the events of the card it names, and records the steps as Pack-Man’s', async () => {
    const fetcher = found();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await adapter({ fetcher, recorder, env: {}, trawl: null, browserExecutablePath: null, userAgent: 'SyntheticHost/1.0' })
      .track({ number: ' a0000 0017 ' }, { budgetMs: 2000 });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `https://asapcouriers.gr/tracking?number=${DELIVERED}`,
      `https://asapcouriers.gr/api/public/tracking-events.php?serial=${DELIVERED}`,
    ]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-07-24T12:53:39+03:00',
      delivered_at: '2026-07-24T12:53:39+03:00', signed_by: 'Π. ΠΑΡΑΛΗΠΤΗΣ', receiver_address: 'ΟΔΟΣ 1, ΑΘΗΝΑ', courier_name: 'ΟΔΗΓΟΣ' });
    expect(viewerText(result)).not.toMatch(/ΠΑΡΑΛΗΠΤΗΣ|ΟΔΟΣ|ΟΔΗΓΟΣ/);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'pack-man', step: 'direct', outcome: 'ok' }));
  });

  it('keeps an unknown voucher, a block page and a moved route apart', async () => {
    const lookup = (response: Response) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number: UNKNOWN });
    await expect(lookup(html(NOT_FOUND))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(html('<html><title>Just a moment...</title></html>', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(new Response('', { status: 301, headers: { Location: 'https://asapcouriers.gr/' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('rejects codes Pack-Man does not issue, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['A-0000001', 'A-000000170', 'AB-00000017', '00000017', '1-00000017', 'GR000000000GR', `A-${'0'.repeat(63)}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizePackManNumber(' a-0000 0017 ')).toBe(DELIVERED);
    expect(normalizePackManNumber('A00000017')).toBe(DELIVERED);
  });

  it('recognizes a voucher the tracker knows, and not one it does not know or Pack-Man does not issue', async () => {
    await expect(carrier(found()).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: '2026-07-24T09:53:39.000Z', finished: true });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(html(NOT_FOUND))).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).recognize!('AB12345678')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('routes a voucher filed under Pack-Man to the adapter', async () => {
    const tracker = createTracker({ fetcher: found(), providers: [], env: {} });
    await expect(tracker.track({ number: DELIVERED, carrier: 'pack-man' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'pack-man', source: 'pack-man', result: { current_stage: 'delivered' } });
  });
});

describe('Pack-Man numbers and links', () => {
  it('claims no letter and eight digits, which other carriers issue too', () => {
    for (const number of [DELIVERED, UNKNOWN, 'A00000017']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('pack-man');
    }
  });

  it('reads its former search page, share link and voucher search as links', () => {
    for (const link of [
      `https://pack-man.gr/anazitisi-apostolis.html?code=${DELIVERED}`,
      `https://pack-man.gr/t/${DELIVERED}`,
      `https://www.courier.pack-man.gr/pegasus/courier04/search00.php?pcode=SEARCHVOUCHER&r18p01=${DELIVERED}`,
    ]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: 'pack-man', source: 'link' });
    }
  });
});

describe('Pack-Man status vocabulary', () => {
  it('repeats ASAP Couriers’ and answers each entry with its stage', () => {
    expect(statuses.entries).toEqual(asapStatuses.entries);
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'pack-man', providerCode: entry.code, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
  });
});
