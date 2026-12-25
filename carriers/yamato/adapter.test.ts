import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, normalizeYamatoNumber, parse, YamatoTracker } from './adapter.js';

const NUMBER = '123456789012';
const fixture = () => readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');

describe('Yamato parser', () => {
  // Read on 2 January 2026 in Japan, after the fixture's New Year crossing.
  const READ = Date.parse('2026-01-02T03:00:00Z');

  it('reads yearless scan dates in the latest year up to the read, keeping a New Year crossing in order', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER, READ));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-01-01T09:48:00Z',
      delivered_at: '2026-01-01T09:48:00Z', timezone: 'Asia/Tokyo', service_name: '宅急便' });
    expect(result.events).toHaveLength(4);
    expect(result.events?.[0]).toEqual({ description: '配達完了', stage: 'delivered', location: 'Example delivery office',
      provider_time_text: '01月01日 18:48', time: '2026-01-01T09:48:00Z' });
    expect(result.events?.at(-1)).toMatchObject({ description: '荷物受付', stage: 'accepted', provider_time_text: '12月31日 16:43',
      time: '2025-12-31T07:43:00Z' });
    expect(result.events?.map((event) => event.time)).toEqual(['2026-01-01T09:48:00Z', '2026-01-01T05:44:00Z',
      '2025-12-31T08:00:00Z', '2025-12-31T07:43:00Z']);
    expect(result.expected_delivery).toBeUndefined();
    expect(result.events?.[1]).toMatchObject({ stage: 'in_transit' });
    // Read later in the year, the newest scan stays in the year before the read.
    expect(parse(fixture(), NUMBER, Date.parse('2026-12-15T10:42:00Z')).events?.at(-1)?.time).toBe('2025-12-31T07:43:00Z');
    // Read on New Year's Eve in Japan, a scan dated the next day is no later than the day after the read.
    expect(parse(fixture(), NUMBER, Date.parse('2025-12-31T14:00:00Z')).last_update).toBe('2026-01-01T09:48:00Z');
  });

  it('keeps two rows a few minutes out of order in one year', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').eq(2).find('.date').text('01月01日 18:50');
    expect(parse($.html(), NUMBER, READ).events?.slice(0, 2).map((event) => event.time))
      .toEqual(['2026-01-01T09:48:00Z', '2026-01-01T09:50:00Z']);
  });

  it('normalizes an explicitly supplied year in Japan and reads the rows before it back from it', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').last().find('.date').text('2024年01月01日 18:48');
    const result = parse($.html(), NUMBER, READ);
    expect(result.last_update).toBe('2024-01-01T09:48:00Z');
    expect(result.delivered_at).toBe('2024-01-01T09:48:00Z');
    expect(result.events?.at(-1)?.time).toBe('2023-12-31T07:43:00Z');
  });

  it('reads a shipper instruction dated by its day alone', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail > ol').prepend('<li><div class="item">出荷指示</div><div class="date">12月31日</div><div class="name">Example shop</div></li>');
    const result = parse($.html(), NUMBER, READ);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events?.at(-1)).toEqual({ description: '出荷指示', stage: 'registered', location: 'Example shop',
      provider_time_text: '12月31日', local_time: '2025-12-31' });
    $('.tracking-invoice-block-detail li').first().find('.date').text('2025年12月30日');
    expect(parse($.html(), NUMBER, READ).events?.at(-1)).toMatchObject({ local_time: '2025-12-30', provider_time_text: '2025年12月30日' });
    expect(parse($.html(), NUMBER, READ).events?.at(-1)).not.toHaveProperty('time');
  });

  it.each(['02月30日 10:00', '13月01日 10:00', '01月01日 25:00', '2025年02月29日 10:00', '02月30日', '12月31日 10', 'unknown'])('rejects invalid date %s', (date) => {
    expect(() => parse(fixture().replace('01月01日 18:48', date), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps unknown current wording and each event mapping independent', () => {
    const html = fixture().replace('class="tracking-invoice-block-state-title">配達完了', 'class="tracking-invoice-block-state-title">New wording');
    expect(parse(html, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'New wording' });
    expect(parse(html, NUMBER).current_stage).toBeUndefined();
    expect(parse(html, NUMBER).events?.[0]!.stage).toBe('delivered');
  });

  it.each([
    ['配達中', 'out_for_delivery', 'out_for_delivery'],
    ['配達準備中', 'in_transit', 'in_transit'],
    ['通関中', 'in_transit', 'customs'],
    ['ご来店予定（保管中）', 'in_transit', 'ready_for_pickup'],
    ['保管中（ご指定店）', 'in_transit', 'ready_for_pickup'],
    ['引渡', 'in_transit', 'in_transit'],
    ['委託先引渡', 'in_transit', 'in_transit'],
    ['返品完了', 'exception', 'returned'],
    ['海外荷物受付', 'in_transit', 'accepted'],
    ['海外発送', 'in_transit', 'in_transit'],
  ])('maps the documented current label %s without completing an intermediary handoff', (wording, status, stage) => {
    const $ = load(fixture());
    $('.tracking-invoice-block-state-title').text(wording);
    $('.tracking-invoice-block-detail li').last().find('.item').text(wording);
    expect(parse($.html(), NUMBER)).toMatchObject({ status, current_stage: stage });
  });

  it.each([
    ['配達完了（宅配ボックス）', 'delivered', 'delivered'],
    ['持戻（ご不在）', 'exception', 'failed_attempt'],
    ['持戻（置き配不能）サイズオーバー', 'exception', 'failed_attempt'],
    ['持戻（その他）', 'exception', 'failed_attempt'],
    ['持戻（引継中）', 'exception', 'failed_attempt'],
    ['持戻（別の理由）', 'exception', 'failed_attempt'],
    ['依頼受付（再配達）', 'in_transit', 'in_transit'],
  ])('maps the live current label %s', (wording, status, stage) => {
    const $ = load(fixture());
    $('.tracking-invoice-block-state-title').text(wording);
    $('.tracking-invoice-block-detail li').last().find('.item').text(wording);
    const result = parse($.html(), NUMBER);
    expect(result).toMatchObject({ status, current_stage: stage, last_status_text: wording });
    expect(result.events?.[0]!.stage).toBe(stage);
  });

  it('tells a parcel left in the delivery box, and no place for one handed over', () => {
    const page = (wording: string) => { const $ = load(fixture()); $('.tracking-invoice-block-state-title').text(wording); return parse($.html(), NUMBER, READ); };
    const box = page('配達完了（宅配ボックス）');
    expect(box.delivery_note).toBe('宅配ボックス');
    expect(viewerText(box)).not.toContain('宅配ボックス');
    for (const wording of ['配達完了', '持戻（宅配BOX不可）120以上']) expect(page(wording)).not.toHaveProperty('delivery_note');
  });

  it('expects the summary\'s planned day, in its slot when it names one, until the parcel arrives or is sent back', () => {
    const page = (planned: string, wording = '輸送中', now = '2025-12-31T09:00:00Z', third = '依頼受付（再配達）', missed = false) => {
      const $ = load(fixture());
      $('.tracking-invoice-block-summary .data').last().text(planned);
      $('.tracking-invoice-block-detail li').last().remove();
      $('.tracking-invoice-block-detail li').last().find('.item').text(third);
      if (missed) $('.tracking-invoice-block-detail li').eq(1).html('<div class="item">持戻（ご不在）</div><div class="date">01月01日 11:00</div><div class="name"></div>');
      $('.tracking-invoice-block-state-title').text(wording);
      return normalizeCarrierResult(parse($.html(), NUMBER, Date.parse(now)));
    };
    // The page leaves the year out: the day is the nearest one, over New Year too.
    expect(page('01/02').expected_delivery).toBe('2026-01-02');
    expect(page('01/01', '輸送中', '2025-12-31T09:00:00Z').expected_delivery).toBe('2026-01-01');
    // A day before the newest scan, on 1 January, has passed, and a missed round leaves only a later one.
    expect(page('12/31').expected_delivery).toBeUndefined();
    expect(page('01/01 18:00-20:00', '持戻（ご不在）', '2026-01-01T12:00:00Z').expected_delivery).toBeUndefined();
    expect(page('01/02', '持戻（ご不在）', '2026-01-01T12:00:00Z').expected_delivery).toBe('2026-01-02');
    expect(page('01/02 14:00-16:00').expected_delivery).toBe('2026-01-02 14:00–16:00');
    // A new round booked after a missed one can be the same day's; a depot's scan books none.
    const now = '2026-01-01T12:00:00Z';
    expect(page('01/01 18:00-20:00', '輸送中', now, undefined, true).expected_delivery).toBe('2026-01-01 18:00–20:00');
    expect(page('01/01 18:00-20:00', '輸送中', now, '作業店通過', true).expected_delivery).toBeUndefined();
    // Once its hours have passed the slot is its day alone.
    expect(page('01/01 08:00-10:00').expected_delivery).toBe('2026-01-01');
    expect(page('01/02 午前中').expected_delivery).toBe('2026-01-02');
    for (const empty of ['-', '', '02/30']) expect(page(empty).expected_delivery).toBeUndefined();
    expect(page('01/02', '配達完了').expected_delivery).toBeUndefined();
    expect(page('01/02', '返品').expected_delivery).toBeUndefined();
    expect(page('01/02', '輸送中', '2025-12-31T09:00:00Z', '返品').expected_delivery).toBeUndefined();
  });

  it('reads a parcel on its way back as an exception, not as returned', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').eq(1).find('.item').text('返品');
    $('.tracking-invoice-block-detail li').eq(2).find('.item').text('作業店通過');
    $('.tracking-invoice-block-detail li').last().find('.item').text('配達中');
    $('.tracking-invoice-block-state-title').text('配達中');
    const result = parse($.html(), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(result.events?.map((event) => event.stage)).toEqual(['exception', 'exception', 'exception', 'accepted']);
    expect(withReturnStates(result).events?.map((event) => event.return_state ?? null)).toEqual(['under_way', 'under_way', 'under_way', null]);
  });

  it('keeps a delivery after return dispatch on the return leg', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').eq(2).find('.item').text('返品');
    const result = parse($.html(), NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.[0]).toMatchObject({ stage: 'returned', provider_leg: 'return' });
    expect(result.events?.at(-1)?.stage).toBe('accepted');
    expect(result.delivered_at).toBeUndefined();
  });

  it.each([
    ['New return wording', 'unknown', undefined],
    ['持戻（休業）', 'exception', 'failed_attempt'],
  ])('retains return-leg evidence independently from current wording %s', (wording, status, stage) => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').eq(2).find('.item').text('返品');
    $('.tracking-invoice-block-detail li').last().find('.item').text(wording);
    $('.tracking-invoice-block-state-title').text(wording);
    const result = parse($.html(), NUMBER);
    expect(result.status).toBe(status); expect(result.current_stage).toBe(stage);
    expect(result.events?.[0]).toMatchObject({ description: wording, provider_leg: 'return' });
    expect(result.events?.[0]!.stage).toBe(stage);
    expect(result.delivered_at).toBeUndefined();
  });

  it('dates a yearless current return from the read, not from an older dated scan', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').first().find('.date').text('2024年12月31日 16:43');
    $('.tracking-invoice-block-detail li').eq(2).find('.item').text('返品');
    const result = parse($.html(), NUMBER, READ);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update: '2026-01-01T09:48:00Z' });
    expect(result.events?.[1]).toMatchObject({ stage: 'exception', time: '2026-01-01T05:44:00Z' });
    expect(result.events?.at(-1)?.time).toBe('2024-12-31T07:43:00Z');
  });

  it.each(['wrong', 'duplicate', 'missing', 'input-only'])('rejects %s detail identity', (mode) => {
    const $ = load(fixture());
    if (mode === 'wrong') $('.tracking-invoice-block-title').text('1件目：9999-9999-9999');
    if (mode === 'duplicate') $('body').append($('.parts-tracking-invoice-block').clone());
    if (mode === 'missing' || mode === 'input-only') $('.tracking-invoice-block-title').remove();
    if (mode === 'input-only') $('body').prepend(`<input name="number01" value="${NUMBER}">`);
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('accepts only explicit identity-bound absence and preserves broken empty replies', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail').remove();
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    $('.tracking-invoice-block-state-title').text('伝票番号未登録');
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    $('.tracking-invoice-block-title').text('1件目：9999-9999-9999');
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a number of a service the page does not track as inconclusive, bound to the number', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-state-title').text('問い合わせ対象外');
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    $('.tracking-invoice-block-detail').remove();
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'unsupported_service' }));
    $('.tracking-invoice-block-title').text('1件目：9999-9999-9999');
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects contradictory missing-shipment states with positive history', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-state-title').text('伝票番号未登録');
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects incomplete rows, challenges and generic HTML', () => {
    const $ = load(fixture());
    $('.tracking-invoice-block-detail li').last().find('.date').remove();
    expect(() => parse($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse('<title>Just a moment...</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse('<title>Maintenance</title>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('deduplicates exact rows and bounds returned history', () => {
    const $ = load(fixture());
    const list = $('.tracking-invoice-block-detail ol');
    const scan = list.children('li').last();
    list.append(scan.clone());
    expect(parse($.html(), NUMBER).events).toHaveLength(4);
    for (let i = 0; i < 105; i++) {
      const extra = scan.clone(); extra.find('.name').text(`Example office ${i}`); list.append(extra);
    }
    expect(parse($.html(), NUMBER).events).toHaveLength(100);
    expect(parse($.html(), NUMBER).events?.[0]!.location).toBe('Example office 104');
  });

  it('backs declared capabilities with synthetic data', () => {
    const capabilities = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8')).capabilities as string[];
    const result = parse(fixture(), NUMBER);
    const onItsWay = normalizeCarrierResult(parse(fixture().replaceAll('配達完了', '輸送中').replace('>01/01<', '>01/02 14:00-16:00<'), NUMBER, READ));
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)),
      service_name: Boolean(result.service_name), delivered_at: Boolean(result.delivered_at), eta: Boolean(onItsWay.expected_delivery),
      eta_window: Boolean(onItsWay.expected_delivery?.includes('14:00–16:00')),
      delivery_note: Boolean(parse(fixture().replaceAll('配達完了', '配達完了（宅配ボックス）'), NUMBER, READ).delivery_note) };
    for (const capability of capabilities) expect(checks[capability], capability).toBe(true);
  });

  it('names the service in half-width letters, and none when the summary does not say', () => {
    const html = (data: string) => fixture().replace('<div class="data">宅急便</div>', `<div class="data">${data}</div>`);
    expect(parse(html(' ＥＡＺＹ '), NUMBER).service_name).toBe('EAZY');
    expect(parse(html('ネコポス'), NUMBER).service_name).toBe('ネコポス');
    expect(parse(html(''), NUMBER)).not.toHaveProperty('service_name');
    expect(parse(fixture().replace('商品名：', '品名：'), NUMBER)).not.toHaveProperty('service_name');
  });
});

describe('Yamato retrieval', () => {
  it('uses one bounded form submission without session state per lookup', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture()));
    const instance = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(instance.id).toBe('yamato'); expect(instance.steps).toEqual(['direct']);
    expect(normalizeYamatoNumber('1234-5678-9012')).toBe(NUMBER);
    await instance.track({ number: '1234-5678-9012' }); await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toBe('https://toi.kuronekoyamato.co.jp/cgi-bin/tneko');
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
      expect(String(init?.body)).toBe(`number00=1&number01=${NUMBER}`);
      expect(new Headers(init?.headers).has('cookie')).toBe(false);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('is asked only from Japan, and recognizes from the same lookup', async () => {
    // Synthetic: the first eleven digits leave 4 divided by seven.
    expect(recognitionAskedCarriers('100000000004', { countryHint: 'JP' })).toContain('yamato');
    expect(recognitionAskedCarriers('100000000004')).not.toContain('yamato');
    expect(recognitionAskedCarriers('100000000005', { countryHint: 'JP' })).not.toContain('yamato');
    const answering = (state?: string, history = true) => {
      const $ = load(fixture());
      if (state) $('.tracking-invoice-block-state-title').text(state);
      if (!history) $('.tracking-invoice-block-detail').remove();
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response($.html()));
      return { fetcher, instance: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }) };
    };
    await expect(answering().instance.recognize!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityAt: expect.stringMatching(/-01-01T09:48:00(?:\.000)?Z$/) });
    await expect(answering('伝票番号未登録', false).instance.recognize!(NUMBER)).resolves.toEqual({ known: false });
    await expect(answering('問い合わせ対象外', false).instance.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
    const { fetcher, instance } = answering();
    await expect(instance.recognize!('UL000000005JP')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['123', '1234567890123', 'ABC123456789', '123456789012&number02=123'])('rejects unsupported input %s before I/O', async (number) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YamatoTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [404, 'transport'], [410, 'transport'], [503, 'maintenance']])('does not confuse HTTP %s with shipment absence', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('Failure', { status: Number(status) }));
    await expect(new YamatoTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('propagates cancellation and enforces fractional budgets and streaming limits', async () => {
    const unused = vi.fn<typeof fetch>();
    await expect(new YamatoTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(unused).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>((resolve) => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted(); return new Response(fixture());
    });
    await expect(new YamatoTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 20.5 })).rejects.toMatchObject({ kind: 'transport' });
    const oversized = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new YamatoTracker({ fetcher: oversized }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
  });
});
