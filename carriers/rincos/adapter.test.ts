import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { noHistoryHandoff } from '../../core/catalog/handoff.js';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, RincosTracker, RINCOS_TRACKING_PAGE } from './adapter.js';
import { normalizeRincosNumber, parseRincos, RINCOS_MAX_BYTES } from './parser.js';
import { rincosStage, statusMap } from './status.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '82100000000017', OTHER = '82100000000024';
const fixture = () => readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const edit = (change: (page: ReturnType<typeof load>) => void) => { const page = load(fixture()); change(page); return page.html(); };
const setDetail = (page: ReturnType<typeof load>, name: string, value: string) => {
  page('table.type_detail th').filter((_, node) => page(node).text() === name).next('td').text(value);
};
const emptyHistory = (page: ReturnType<typeof load>) => { page('table.type_list tbody, table.type_list1 tbody').empty(); };
const absent = () => edit(page => {
  emptyHistory(page); setDetail(page, 'Rincos Tracking No.', ''); setDetail(page, 'STATUS', '');
  page('.Tracking_tit2').text(`해당 번호의 정보가 없습니다. [ ${NUMBER} ]`);
});

describe('Rincos rendered history', () => {
  it('reads both legs, including collapsed rows, with safe partner metadata and native clock precision', () => {
    const result = normalizeCarrierResult(parseRincos(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-01-04T11:10:00',
      expected_delivery: null, destination_country: 'JP', delivery_carrier: 'sagawa', delivery_tracking_number: '100000000004' });
    expect(result.events).toHaveLength(8);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-01-04T11:10:00', location: 'EXAMPLE DEPOT JAPAN', stage: 'delivered' });
    expect(result.events?.[2]).toMatchObject({ stage: 'in_transit', description: 'Customs clearance completed' });
    expect(result.events?.[3]).toMatchObject({ stage: 'customs' });
    expect(result.events?.at(-2)).toMatchObject({ local_time: '2026-01-02T10:20', stage: 'accepted' });
    expect(result.events?.at(-1)).toMatchObject({ stage: 'registered', stage_source: 'carrier_map' });
    expect(result.events?.at(-1)).not.toHaveProperty('location');
    expect(result.events?.[4]).not.toHaveProperty('location');
    expect(result.events?.every(event => !event.time && !event.time_zone)).toBe(true);
    expect(result).not.toHaveProperty('summary_only');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|example.invalid|Invoice Print|printParam/);
    expect(result.sender_name).toBe('Example Exporter');
    expect(parseRincos(edit(page => setDetail(page, 'Shipper', '****')), NUMBER)).not.toHaveProperty('sender_name');
    // The consignee, and each remark after the words it stands beside, whose stage is read without it.
    expect(result.receiver_name).toBe('Jane Example');
    expect(result.events?.slice(-2).map(event => event.description)).toEqual(['Shipment Picked up (Left with reception)',
      'On Its Way to Rincos Sorting Center (This does not indicate receipt by the Rincos)']);
    expect(statusMapAnswer({ carrier: 'rincos', providerCode: null, description: 'Shipment Picked up (Left with reception)' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
  });

  it('preserves the two leg sequences instead of comparing unrelated local clocks', () => {
    const html = fixture().replaceAll('2026-01-03', '2026-01-02').replaceAll('2026-01-04', '2026-01-02');
    const events = parseRincos(html, NUMBER).events!;
    expect(events[0]).toMatchObject({ local_time: '2026-01-02T11:10:00', stage: 'delivered' });
    expect(events[5]).toMatchObject({ local_time: '2026-01-02T16:30', description: 'Processing at GMP Airport' });
  });

  it('preserves an explicitly stated offset and never copies it onto other clocks', () => {
    const result = parseRincos(fixture().replace('2026-01-04 11:10:00', '2026-01-04 11:10:00+05:45'), NUMBER);
    expect(result.events?.[0]).toMatchObject({ time: '2026-01-04T11:10:00+05:45', local_time: '2026-01-04T11:10:00' });
    expect(result.last_update).toBe('2026-01-04T11:10:00+05:45');
    expect(result.events?.slice(1).every(event => !event.time)).toBe(true);
  });

  it.each(['2026-02-30 11:10:00', '2026-01-04 24:10:00', '2026-01-04 11:10:60',
    '2026-01-04 11:10:00+99:00', '2026-01-04 11:10:00+01:99', ''])('rejects malformed newest clock %s', clock => {
    expect(() => parseRincos(fixture().replace('2026-01-04 11:10:00', clock), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('requires the whole printed Rincos identity as well as the query echo', () => {
    for (const value of [OTHER, NUMBER + '9', NUMBER + ' '.repeat(700) + '9', NUMBER.slice(0, 10) + '****', '']) {
      const html = edit(page => setDetail(page, 'Rincos Tracking No.', value));
      expect(() => parseRincos(html, NUMBER)).toThrow();
    }
    expect(() => parseRincos(edit(page => { page('input[name="P_VAL"]').attr('value', OTHER); }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseRincos(edit(page => { page('table.type_detail').clone().appendTo('#frm'); }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseRincos(edit(page => {
      page('#btn_print2').parent().append(`<span>${OTHER}</span>`);
    }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseRincos(edit(page => {
      page('#btn_print2').parent().after(`<span>${OTHER}</span>`);
    }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('leaves an explicit no-information notice and empty or expired history inconclusive', () => {
    expect(() => parseRincos(absent(), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    for (const html of [absent().replace(NUMBER + ' ]', OTHER + ' ]'), absent().replace('해당 번호의 정보가 없습니다.', 'History expired.'),
      edit(page => { page('.Tracking_tit2').text(`해당 번호의 정보가 없습니다. [ ${NUMBER} ]`); }),
      edit(page => { emptyHistory(page); setDetail(page, 'STATUS', ''); })]) {
      expect(() => parseRincos(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('marks a bound summary without its milestone as partial, without inventing a scan time', () => {
    const summary = parseRincos(edit(emptyHistory), NUMBER);
    expect(summary).toMatchObject({ current_stage: 'delivered', summary_only: true, events: [], last_update: null, last_update_local: null });
    const partial = parseRincos(edit(page => { page('.type_list1 tr').last().remove(); }), NUMBER);
    expect(partial).toMatchObject({ current_stage: 'delivered', history_truncated: true, last_status_text: 'Delivered', last_update_local: '2026-01-04T08:10:00' });
    expect(partial).not.toHaveProperty('summary_only');
    expect(partial.events?.[0]).toMatchObject({ stage: 'in_transit' });
  });

  it('retains new wording without staging it as a previous scan', () => {
    const html = edit(page => { setDetail(page, 'STATUS', 'New carrier milestone'); page('.type_list1 tr').last().children('td').eq(1).text('New carrier milestone'); });
    const result = parseRincos(html, NUMBER);
    expect(result.status).toBe('unknown');
    expect(result).not.toHaveProperty('current_stage');
    expect(result.events?.[0]).not.toHaveProperty('stage');
  });

  it('recognizes only the named partner and its intact number, and drops field tokens as places', () => {
    const html = edit(page => {
      setDetail(page, 'Local Courier', 'FedEx MallTail(Nation Code : US)');
      page('.type_list1 tr').last().children('td').eq(2).text('DELIVERY_LOCATION(DL)');
    });
    const result = parseRincos(html, NUMBER);
    expect(result).toMatchObject({ delivery_carrier: 'fedex', delivery_tracking_number: '100000000004', destination_country: 'US' });
    expect(result.events?.[0]).not.toHaveProperty('location');
    for (const [name, value] of [['Local Courier', 'Other Local Service(Nation Code : JP)'], ['Local Tracking No.', '100000000004 EXTRA']]) {
      expect(parseRincos(edit(page => setDetail(page, name!, value!)), NUMBER)).not.toHaveProperty('delivery_carrier');
    }
  });

  it('hands a parcel on to GOFO by its own waybill alone', () => {
    const gofo = (number: string) => parseRincos(edit(page => {
      setDetail(page, 'Local Courier', 'Gofo(Nation Code : US)'); setDetail(page, 'Local Tracking No.', number);
    }), NUMBER);
    expect(gofo('GFUS00000000000001')).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS00000000000001', destination_country: 'US' });
    expect(gofo('100000000004')).not.toHaveProperty('delivery_carrier');
  });

  it("hands a French parcel of B2C Europe's on to Colis Privé, whose sentences its history holds, by Colis Privé's own number", () => {
    const french = (courier: string, number: string, words: string) => parseRincos(edit(page => {
      setDetail(page, 'Local Courier', courier); setDetail(page, 'Local Tracking No.', number);
      const cells = page('.type_list1 tbody tr').eq(3).children('td');
      cells.eq(1).text('In Transit'); cells.eq(2).text(words);
    }), NUMBER);
    const sentence = 'Votre colis est arrivé sur notre agence régionale de distribution.';
    expect(french('B2C Europe(Nation Code : FR)', 'LK0000000017', sentence))
      .toMatchObject({ delivery_carrier: 'colis-prive', delivery_tracking_number: 'LK0000000017', destination_country: 'FR' });
    // Another country, another carrier's number, or a history without Colis Privé's words: B2C Europe hands parcels to many.
    for (const other of [french('B2C Europe(Nation Code : DE)', 'LK0000000017', sentence), french('B2C Europe(Nation Code : FR)', '6A00000000017', sentence),
      french('B2C Europe(Nation Code : FR)', 'LK0000000017', 'EXAMPLE HUB')]) expect(other).not.toHaveProperty('delivery_carrier');
  });

  it("dates the forwarder's rows abroad in Korean time, wherever they are, and leaves the courier's their own clock", () => {
    const place = (page: ReturnType<typeof load>, row: number, words: string, where: string) => {
      const cells = page('.type_list1 tbody tr').eq(row).children('td'); cells.eq(1).text(words); cells.eq(2).text(where);
    };
    const events = parseRincos(edit(page => {
      place(page, 0, 'International flight has arrived', 'CHICAGO, ILLINOIS, US');
      place(page, 1, 'Start Customs Clearence', 'CHICAGO, ILLINOIS, US');
      place(page, 3, 'Arrived at GOFO Regional Hub', 'Example Town, IL');
      place(page, 4, 'Arrived at FedEx hub', 'MEMPHIS, TN, US');
    }), NUMBER).events!;
    expect(events[4]).toMatchObject({ local_time: '2026-01-03T09:10:00', time: '2026-01-03T09:10:00+09:00', time_zone: 'Asia/Seoul', time_zone_basis: 'carrier',
      location: 'CHICAGO, ILLINOIS, US' });
    expect(events[3]).toMatchObject({ time: '2026-01-03T11:10:00+09:00', stage: 'customs' });
    for (const event of events.slice(0, 2)) expect(event).not.toHaveProperty('time');
  });

  it("shows a courier's sentence in the Location column after the scan's words, not as a place", () => {
    const events = parseRincos(edit(page => {
      const cells = page('.type_list1 tbody tr').eq(3).children('td');
      cells.eq(1).text('In Transit'); cells.eq(2).text('Votre colis est pris en charge par le transporteur.');
      page('.type_list1 tbody tr').eq(4).children('td').eq(2).text('Rio de Janeiro');
    }), NUMBER).events!;
    expect(events[1]).toMatchObject({ description: 'In Transit (Votre colis est pris en charge par le transporteur.)', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events[1]).not.toHaveProperty('location');
    expect(events[0]).toMatchObject({ location: 'Rio de Janeiro' });
  });

  it("dates Colis Privé's sentences on Paris's clock, winter and summer, and its email note is no place", () => {
    const read = (day: string) => parseRincos(edit(page => {
      setDetail(page, 'Local Courier', 'Colis Prive(Nation Code : FR)');
      ['Votre colis est arrivé sur notre agence régionale de distribution.', 'Notification Colis MET : email', 'Colis reçu par le distributeur'].forEach((words, index) => {
        const cells = page('.type_list1 tbody tr').eq(index + 2).children('td');
        cells.eq(0).text(`${day} 0${index + 2}:59:00`); cells.eq(1).text('In Transit'); cells.eq(2).text(words);
      });
    }), NUMBER).events!;
    const events = read('2026-01-04');
    expect(events[0]).toMatchObject({ time: '2026-01-04T04:59:00+01:00', local_time: '2026-01-04T04:59:00', time_zone: 'Europe/Paris', time_zone_basis: 'carrier',
      description: 'In Transit (Colis reçu par le distributeur)', stage: 'in_transit' });
    expect(events[1]).toMatchObject({ time: '2026-01-04T03:59:00+01:00', description: 'In Transit (Notification Colis MET : email)' });
    expect(events[1]).not.toHaveProperty('location');
    expect(events[2]).toMatchObject({ time: '2026-01-04T02:59:00+01:00' });
    expect(read('2026-07-04')[0]).toMatchObject({ time: '2026-07-04T04:59:00+02:00' });
    // A row before them that names no place stays on its own wall clock.
    expect(events[3]).not.toHaveProperty('time');
  });

  it("reads the outcome Colis Privé's sentence tells, whatever label it stands under", () => {
    const read = (label: string, sentence: string) => parseRincos(edit(page => {
      const cells = page('.type_list1 tbody tr').eq(2).children('td');
      cells.eq(1).text(label); cells.eq(2).text(sentence);
    }), NUMBER).events!.find(({ description }) => description!.endsWith(`(${sentence})`));
    expect(read('Out for Delivery', 'Votre colis est en cours de distribution par le livreur')).toMatchObject({ stage: 'out_for_delivery', stage_source: 'carrier_map' });
    expect(read('Delivered', 'Votre colis a été livré en boîte aux lettres')).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map' });
    expect(read('In Transit', 'Nous avons tenté de livrer votre colis.')).toMatchObject({ stage: 'failed_attempt', stage_source: 'carrier_map' });
    // A movement keeps the label's stage.
    expect(read('In Transit', 'Votre colis est pris en charge par le transporteur.')).toMatchObject({ stage: 'in_transit' });
  });

  it('rejects a changed layout, malformed row, extra panel or excessive response', () => {
    for (const html of ['', '<html><body>Unavailable</body></html>', fixture().replace('<th>Remark</th>', '<th>Details</th>'),
      edit(page => { page('.type_list1 tr').last().children('td').last().remove(); }),
      edit(page => { page('.type_list1').clone().appendTo('.css_test'); }), fixture() + ' '.repeat(RINCOS_MAX_BYTES)]) {
      expect(() => parseRincos(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('bounds history rows and marks a retained history cap', () => {
    const many = (count: number) => edit(page => { page('.type_list1').html('<tbody>' + Array.from({ length: count }, (_, index) =>
      `<tr><td>2026-01-04 11:10:00</td><td>Scan ${index}</td><td>Example depot</td></tr>`).join('') + '</tbody>'); });
    expect(parseRincos(many(105), NUMBER)).toMatchObject({ history_truncated: true, events: expect.any(Array) });
    expect(parseRincos(many(105), NUMBER).events).toHaveLength(100);
    expect(() => parseRincos(many(501), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an HTML challenge separate from history failures', () => {
    expect(() => parseRincos('<html><title>Just a moment</title><script src="/cf-chl-check"></script></html>', NUMBER))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseRincos(fixture() + '<div>Please verify you are human</div>', NUMBER))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('maps the observed origin and partner vocabulary while retaining wording provenance', () => {
    for (const entry of statuses.entries) {
      expect(rincosStage(entry.wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
      expect(statusMap.stage(null, entry.wording)).toBe(entry.stage);
      expect(statusMap.stage('UNKNOWN', entry.wording)).toBeUndefined();
    }
    expect(rincosStage('On Its Way to Rincos Sorting Center')?.stage).toBe('registered');
    // The partner's origin facility after the hand-over: Rincos's pickup was the acceptance.
    expect(rincosStage('Arrived at origin facility')?.stage).toBe('in_transit');
    // The flight landing abroad after its departure from Korea.
    expect(rincosStage('International flight has arrived')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The delivering courier's truck from its regional hub is not the delivery round.
    expect(rincosStage('Loaded on Vehicle')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(rincosStage('Uncatalogued milestone')).toBeNull();
  });
});

describe('Rincos HTTP adapter', () => {
  it('makes one bounded whole-number request with the supplied client and user agent', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(fixture()));
    const tracker = adapter({ fetcher, userAgent: 'Parcel-Test/1', recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    expect(tracker.steps).toEqual(['direct', 'retry']);
    expect(tracker.recognize).toBeUndefined();
    expect(await tracker.track({ number: NUMBER }, { budgetMs: 500 })).toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [address, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(address));
    expect(url.origin + url.pathname).toBe(RINCOS_TRACKING_PAGE);
    expect(Object.fromEntries(url.searchParams)).toEqual({ SCGBN: '20', P_VAL: NUMBER });
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'manual', headers: { 'User-Agent': 'Parcel-Test/1' } });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries only a failure to reach Rincos and records its recovery provenance', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('Network unavailable')).mockResolvedValueOnce(new Response(fixture()));
    const step = vi.fn(), lookup = vi.fn();
    await new RincosTracker({ fetcher, recorder: { ...NOOP_RECORDER, step, lookup } }).fetch(NUMBER, { budgetMs: 500 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(step.mock.calls.map(call => call[0])).toMatchObject([
      { step: 'direct', outcome: 'transport' },
      { step: 'retry', outcome: 'ok', fallbackFrom: 'direct', fallbackReason: 'transport' },
    ]);
  });

  it.each([
    [403, 'Blocked', 'challenge'], [429, 'Slow down', 'rate_limited'], [500, 'Unavailable', 'indeterminate'],
    [301, '', 'transport'], [404, '', 'transport'], [410, '', 'transport'], [204, null, 'indeterminate'],
    [200, '<html>captcha</html>', 'challenge'], [200, '{"unexpected":true}', 'schema'], [200, absent(), 'indeterminate'],
  ])('preserves HTTP %s failure %s without retrying', async (status, body, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status, headers: { 'Retry-After': '60' } }));
    await expect(new RincosTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('enforces the byte cap while streaming the response', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new Uint8Array(RINCOS_MAX_BYTES)); controller.enqueue(new Uint8Array(1));
    }, cancel });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    await expect(new RincosTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'response_too_large' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('refuses invalid numbers, spent budgets and cancelled calls before requesting', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new RincosTracker({ fetcher });
    expect(normalizeRincosNumber('81100000000010')).toBe('81100000000010');
    for (const number of ['10000000000017', '8210000000001', NUMBER + '9', 'EXAMPLE']) {
      expect(() => normalizeRincosNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
      await expect(tracker.fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(tracker.fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    const controller = new AbortController(), reason = new Error('Caller cancelled'); controller.abort(reason);
    await expect(tracker.fetch(NUMBER, { signal: controller.signal })).rejects.toBe(reason);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('passes cancellation and the total deadline to a hanging request', async () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!; signals.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const started = performance.now();
    await expect(new RincosTracker({ fetcher }).fetch(NUMBER, { budgetMs: 60 })).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(500);
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });
});

it('preserves the delivery handoff without origin scans', async () => {
  const result = Promise.resolve().then(() => parseRincos(edit(page => { emptyHistory(page); setDetail(page, 'STATUS', ''); }), NUMBER));
  await expect(result.catch(error => noHistoryHandoff('rincos', NUMBER, error)))
    .resolves.toMatchObject({ carrier: 'sagawa', number: parseRincos(fixture(), NUMBER).delivery_tracking_number });
});
