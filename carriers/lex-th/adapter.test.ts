import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseLexThaiSearch } from './parser.js';
import found from './fixtures/found.json' with { type: 'json' };
import unknown from './fixtures/unknown.json' with { type: 'json' };

const number = 'LEXPU0718466614';

describe('LEX Thailand guest tracking', () => {
  it('reads the shared LEX status as a Thai summary', () => {
    expect(parseLexThaiSearch(found, number)).toMatchObject({ current_stage: 'delivered',
      provider_code: 'domestic_delivered', timezone: 'Asia/Bangkok', summary_only: true, events: [] });
  });

  it('requires a Thai leg when the whole number matches', () => {
    const data = structuredClone(found);
    data.data[0]!.firstMileShippingProvider = 'Cainiao';
    expect(parseLexThaiSearch(data, number)).toMatchObject({ status: 'delivered' });
    data.data[0]!.lastMileShippingProvider = 'LEX MY';
    expect(() => parseLexThaiSearch(data, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLexThaiSearch(found, 'LEXPU9900000007')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLexThaiSearch(unknown, 'LEXDO9900000007')).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('reads a status key that names its leg before a slash', () => {
    const data = structuredClone(found);
    data.data[0]!.packageStatus = 'domestic_pickup/sign_in_success';
    expect(parseLexThaiSearch(data, number)).toMatchObject({ current_stage: 'accepted',
      provider_code: 'domestic_pickup/sign_in_success', last_status_text: 'Order Collected' });
    data.data[0]!.packageStatus = 'domestic_pickup/sign_in_failure';
    expect(parseLexThaiSearch(data, number)).toMatchObject({ current_stage: 'registered', last_status_text: 'Order not received' });
    for (const key of ['domestic_pickup/', '/sign_in_success', 'domestic_pickup/sign_in/success', 'Domestic_pickup/sign_in_success']) {
      data.data[0]!.packageStatus = key;
      expect(() => parseLexThaiSearch(data, number), key).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('is asked by recognition about its numbers, and knows one only when the search lists it', async () => {
    expect(recognitionAskedCarriers(number)).toEqual(['lex-th']);
    expect(recognitionAskedCarriers('LEXDO9900000007')).toEqual(['lex-th']);
    const reply = (body: unknown) => adapter({ fetcher: vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })), recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(reply(found).recognize!(number)).resolves.toMatchObject({ known: true });
    await expect(reply(unknown).recognize!(number)).resolves.toEqual({ known: false });
  });

  it('tracks only through the Thai tenant and the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(found)));
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null,
      browserExecutablePath: null, userAgent: 'Test/1.0' });
    await expect(tracker.track({ number: 'lexpu 0718466614' })).resolves.toMatchObject({ status: 'delivered' });
    expect(tracker.recognize).toBeTypeOf('function');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://lex.th/api/search_packages', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ trackingNumbers: [number] }), signal: expect.any(AbortSignal),
    }));
  });

  it('reads the check page Alibaba gives a refused address as a challenge and does not ask again', async () => {
    // Synthetic, in the layout of the page Alibaba sends a refused address with HTTP 200 in place of the JSON.
    const punish = 'https://lex.th//api/search_packages/_____tmd_____/punish?x5secdata=synthetic&x5step=1';
    const page = `<script>sessionStorage.x5referer = window.location.href;var url = window.location.protocol + "//lex.th//api/search_packages/_____tmd_____/punish?x5secdata=synthetic&x5step=1";window.location.replace(url);window._config_ = {"action":"captcha","url":"${punish}"};</script><!--rgv587_flag:sm-->`;
    const fetcher = vi.fn<typeof fetch>(async () => new Response(page, { headers: { 'Content-Type': 'text/html;charset=UTF-8', bxpunish: '1' } }));
    const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(tracker.track({ number })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
