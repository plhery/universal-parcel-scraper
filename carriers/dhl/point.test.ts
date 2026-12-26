import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDevToolsPage, type FakeExchange, type FakePage } from '../../core/testing/devtoolsPage.js';
import type { StepRecord } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { pickupPoint, readPointReply } from './point.js';

const DATA = 'https://www.dhl.de/int-verfolgen/data';
const ENDPOINT = 'ws://10.0.0.1:3002/' + 's'.repeat(40);
const DECLINE = '//button[starts-with(normalize-space(.), "Alle ablehnen") or starts-with(normalize-space(.), "Alle akzeptieren")]';
const FIELD = '//form//input[@type="text" and @maxlength="15"]';
const POSTCODE = '10115';
const PARCEL = 'TEST000001';
const STATION = 'Packstation 999\nTeststraße 9, 99999 Teststadt';

const link = (place: string) => "<a href='https://www.dhl.de/de/privatkunden/dhl-standorte-finden.html?address=99999:999&preferPackstation=true' "
  + `class='arrowLink' target='_blank'><span class='arrow'></span>${place}</a>`;
const LINKED = `Die Sendung liegt in der ${link('Packstation 999, Teststraße 9, 99999 Teststadt')} zur Abholung bereit.`;
const event = (datum: string, status: string) => ({ datum, status, ort: '' });
const READY = 'The shipment is ready for pick-up at the PACKSTATION';

/** DHL's record of a synthetic parcel that waits, as `search` gives it, or with `status` as the delivery postcode opens it. */
const record = (number: string, status = READY, details: Record<string, unknown> = {}) => ({ sendungen: [{ id: number, sendungsinfo: { gesuchteSendungsnummer: number },
  sendungsdetails: { mehrInformationenVerfuegbar: true, istZugestellt: false, zustellung: {}, ...details,
    sendungsverlauf: { status, datumAktuellerStatus: '2026-08-12T09:00:00+02:00', fortschritt: 4, events: [
      event('2026-08-11T09:00:00+02:00', 'The shipment has been processed in the parcel center.'), event('2026-08-12T09:00:00+02:00', status)] } } }] });
const shipmentOf = (...reply: Parameters<typeof record>) => record(...reply).sendungen[0]!;

describe('the point DHL names for the delivery postcode', () => {
  it('is the place the newest scan links, by name and address', () => {
    expect(pickupPoint(shipmentOf(PARCEL, LINKED))).toBe(STATION);
    expect(pickupPoint(shipmentOf(PARCEL, `Die Sendung liegt ab heute in der ${link('Filiale Teststraße 9 , 99999 Teststadt')} zur Abholung bereit.`)))
      .toBe('Filiale\nTeststraße 9, 99999 Teststadt');
    const moved = shipmentOf(PARCEL, LINKED);
    moved.sendungsdetails.sendungsverlauf.events.push(event('2026-08-10T09:00:00+02:00', `in der ${link('Filiale Altweg 1, 99999 Teststadt')}`));
    expect(pickupPoint(moved)).toBe(STATION);
  });

  it('is the place DHL left the parcel in when that is not the one it was meant for', () => {
    const at = (dropPoint: Record<string, unknown>, mismatch = true) => pickupPoint(shipmentOf(PARCEL, LINKED, { zustellung: { hasPickupLocationMismatch: mismatch, dropPoint } }));
    const address = { street: 'Altweg', houseNumber: '1', postalCode: '99998', city: 'Teststadt' };
    expect(at({ typeKey: 'PACKAGE_STATION', pickupLocationId: '888', ...address })).toBe('Packstation 888\nAltweg 1, 99998 Teststadt');
    expect(at({ typeKey: 'RETAIL_OUTLET', locationDetails: 'Testkiosk', ...address, houseNumber: '' })).toBe('Testkiosk\nAltweg, 99998 Teststadt');
    expect(at({ typeKey: 'RETAIL_OUTLET', ...address })).toBe('Filiale\nAltweg 1, 99998 Teststadt');
    // Without the flag, or a whole address, the scan's own link stands.
    expect(at({ typeKey: 'RETAIL_OUTLET', ...address }, false)).toBe(STATION);
    expect(at({ typeKey: 'RETAIL_OUTLET', ...address, postalCode: '' })).toBe(STATION);
    expect(at({ typeKey: 'PACKAGE_STATION', ...address })).toBe(STATION);
  });

  it('is told apart from a record without one, one worded otherwise, a refused postcode and a refused browser', () => {
    const read = (status: number, body: unknown) => {
      try {
        return readPointReply({ status, headers: {}, truncated: false, body: typeof body === 'string' ? body : JSON.stringify(body) }, PARCEL);
      } catch (error) { return error; }
    };
    expect(read(200, record(PARCEL, LINKED))).toBe(STATION);
    expect(read(200, record(PARCEL))).toMatchObject({ kind: 'not_found', reason: 'no_point' });
    expect(read(200, record(PARCEL, `in der ${link('Testort')}`))).toMatchObject({ kind: 'schema', reason: 'point_unread' });
    expect(read(200, record('TEST000002', LINKED))).toMatchObject({ kind: 'schema' });
    expect(read(406, { error: 'Ihre Eingabe war fehlerhaft.' })).toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch' });
    expect(read(406, { blockTime: Date.now() + 60_000 })).toMatchObject({ kind: 'input_required', reason: 'postcode_mismatch', retryAfterMs: expect.any(Number) });
    expect(read(406, { error: 'Es ist ein Fehler aufgetreten.' })).toMatchObject({ kind: 'challenge', reason: 'point_refused' });
    expect(read(403, '<html>')).toMatchObject({ kind: 'challenge' });
    expect(read(429, '')).toMatchObject({ kind: 'rate_limited' });
    expect(read(503, '')).toMatchObject({ kind: 'maintenance' });
  });
});

describe('a visit of DHL’s page for the point', () => {
  let today = Date.parse('2026-08-12T10:00:00Z');
  let parcels = 0;
  let number = '';
  const search = (): FakeExchange => ({ url: `${DATA}/search?piececode=${number}&noRedirect=true&language=de`, body: '{}' });
  const post = (typed: string, reply: Partial<FakeExchange> = {}): FakeExchange => ({ url: `${DATA}/shipment?language=de`, method: 'POST',
    postData: JSON.stringify({ piececode: number, zip: typed, international: false }), body: JSON.stringify(record(number, LINKED)), ...reply });
  const page = (sends: FakePage['sends'] = (typed) => [post(typed)]): FakePage => ({ loads: [search()], sends,
    elements: { [DECLINE]: [[100, 500, 200, 40]], [FIELD]: [[0, 0, 0, 0], [400, 300, 200, 40]] } });

  /** One lookup in a fresh registry, whose slow visit is run through at once. */
  async function track(postcode: string | null = POSTCODE, options: { budgetMs?: number; status?: string; details?: Record<string, unknown>; env?: Record<string, string>; signal?: AbortSignal } = {}) {
    const steps: StepRecord[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => (String(url).includes('/config')
      ? Response.json({ verfolgenCsrfToken: 'test-csrf', initialWG: 0 }) : Response.json(record(number, options.status, options.details)))));
    const dhl = adapter({ fetcher: fetch, recorder: { step: (step) => { steps.push(step); }, lookup: () => {} }, trawl: null, browserExecutablePath: null,
      env: options.env ?? { DHL_DEVTOOLS_WS_ENDPOINT: ENDPOINT } });
    let done = false;
    const lookup = Promise.resolve(dhl.track({ number, postcode }, { budgetMs: options.budgetMs ?? 60_000, signal: options.signal })).finally(() => { done = true; });
    void lookup.catch(() => {});
    for (let turn = 0; turn < 5_000 && !done; turn += 1) await vi.advanceTimersByTimeAsync(50);
    return { result: await lookup, points: steps.filter(({ step }) => step === 'point') };
  }

  beforeEach(() => {
    // Two days on, no earlier visit counts and no rest runs.
    today += 2 * 86_400_000;
    number = `00340434${String(parcels += 1).padStart(12, '9')}`;
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'Date'], now: today });
    vi.stubGlobal('WebSocket', FakeDevToolsPage);
    FakeDevToolsPage.reset(page());
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('types the postcode into DHL’s own form and adds the place to the history', async () => {
    const { result, points } = await track();
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: STATION });
    expect(result.events).toHaveLength(2);
    expect(points).toMatchObject([{ outcome: 'ok', attempt: 2 }]);
    const [browser] = FakeDevToolsPage.opened;
    expect(browser!.sent.find(({ method }) => method === 'Page.navigate')!.params.url)
      .toBe(`https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${number}`);
    expect(browser!.typed).toBe(POSTCODE);
    expect(browser!.clicks).toHaveLength(2);
    // The same parcel's next lookups take the point from memory, in any registry.
    expect((await track()).result.pickup_point).toBe(STATION);
    expect(FakeDevToolsPage.opened).toHaveLength(1);
  });

  it('is made only for a parcel that waits, has a postcode and more to show, in a host with the browser', async () => {
    for (const lookup of [track(null), track(POSTCODE, { env: {} })]) expect((await lookup).result).not.toHaveProperty('pickup_point');
    expect((await track(POSTCODE, { status: 'The shipment has been processed in the parcel center.' })).result.current_stage).toBe('in_transit');
    expect((await track(POSTCODE, { details: { mehrInformationenVerfuegbar: false } })).result.current_stage).toBe('ready_for_pickup');
    expect((await track(POSTCODE, { budgetMs: 10_000 })).result.current_stage).toBe('ready_for_pickup');
    expect(FakeDevToolsPage.opened).toHaveLength(0);
    // A record that names the place by itself needs no visit.
    expect((await track(POSTCODE, { status: LINKED })).result.pickup_point).toBe(STATION);
    expect(FakeDevToolsPage.opened).toHaveLength(0);
  });

  it('tells a refused postcode once, and takes another', async () => {
    FakeDevToolsPage.reset(page((typed) => [post(typed, typed === POSTCODE ? {} : { status: 406, body: '{"error":"Ihre Eingabe war fehlerhaft."}' })]));
    for (let lookup = 0; lookup < 2; lookup += 1) expect((await track('20095')).result).toMatchObject({ current_stage: 'ready_for_pickup', dpd_postcode_verified: false });
    expect(FakeDevToolsPage.opened).toHaveLength(1);
    expect((await track()).result.pickup_point).toBe(STATION);
  });

  it('keeps the history and leaves DHL’s page alone for two hours, whichever the parcel, after DHL refuses the browser', async () => {
    FakeDevToolsPage.reset(page((typed) => [post(typed, { status: 406, body: '{"error":"Es ist ein Fehler aufgetreten."}' })]));
    const { result, points } = await track();
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(result).not.toHaveProperty('pickup_point');
    expect(points).toMatchObject([{ outcome: 'challenge' }]);
    FakeDevToolsPage.reset(page());
    number = number.replace(/^00340434/, '00340435');
    FakeDevToolsPage.reset(page());
    expect((await track()).points).toEqual([]);
    expect(FakeDevToolsPage.opened).toHaveLength(0);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    expect((await track()).result.pickup_point).toBe(STATION);
  });

  it('leaves a parcel alone for hours after a visit that failed or named no place', async () => {
    const visits: Array<[FakePage, string]> = [[{ ...page(), loads: [] }, 'transport'], [{ ...page(), document: 403 }, 'challenge'],
      [{ ...page(), elements: {} }, 'schema'], [page(() => []), 'transport'], [page((typed) => [post(typed, { body: JSON.stringify(record(number)) })]), 'not_found'],
      // A reply to another parcel or postcode is not this one's.
      [page((typed) => [post(typed, { postData: JSON.stringify({ piececode: 'OTHER', zip: typed }) })]), 'transport'], [{ down: true }, 'transport']];
    for (const [broken, outcome] of visits) {
      today += 2 * 86_400_000;
      vi.setSystemTime(today);
      FakeDevToolsPage.reset(broken);
      const { result, points } = await track();
      expect(result).not.toHaveProperty('pickup_point');
      expect(points).toMatchObject([{ outcome }]);
      expect((await track()).points).toEqual([]);
      expect(FakeDevToolsPage.opened).toHaveLength(1);
    }
  });

  it('is made twenty times a day at most', async () => {
    for (let parcel = 0; parcel < 22; parcel += 1) {
      number = `00340436${String(parcel).padStart(12, '9')}`;
      FakeDevToolsPage.page = page();
      expect((await track()).result.pickup_point).toBe(parcel < 20 ? STATION : undefined);
    }
    expect(FakeDevToolsPage.opened).toHaveLength(20);
  });

  it('ends with the caller’s own cancellation', async () => {
    const caller = new AbortController();
    FakeDevToolsPage.reset(page(() => { caller.abort(new Error('caller left')); return []; }));
    await expect(track(POSTCODE, { signal: caller.signal })).rejects.toThrow('caller left');
  });
});
