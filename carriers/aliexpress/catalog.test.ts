import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers, recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { settleRecognition } from '../../core/recognition/index.js';
import { createTracker } from '../../facade/index.js';

const number = 'DOFR9999999999980HD';
const delivered: unknown = JSON.parse(readFileSync(new URL('./fixtures/delivered-dofr.json', import.meta.url), 'utf8'));
const inTransit = JSON.parse(readFileSync(new URL('./fixtures/in-transit.json', import.meta.url), 'utf8')) as {
  module: Record<string, unknown>[];
};

describe('Cainiao DOFR detection', () => {
  it('normalizes the complete identifier and routes it to Cainiao without a manual selection', async () => {
    const printed = 'dofr 9999999999980 hd';
    expect(parseTrackingInput(printed)).toMatchObject({
      carrier: 'aliexpress', trackingNumber: printed, confidence: 'high',
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(delivered), {
      headers: { 'Content-Type': 'application/json' },
    }));
    const answer = await createTracker({ fetcher, providers: [] }).track({ number: printed });
    expect(answer).toMatchObject({
      carrier: 'aliexpress', source: 'aliexpress', attempts: [{ source: 'aliexpress', kind: 'ok' }],
      result: { status: 'delivered', current_stage: 'delivered', destination_country_name: 'France' },
    });
    expect(answer.result.events.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'registered']);
    expect(answer.result.events[0]).toMatchObject({
      time: '2026-03-04T10:15:00+01:00', instant: '2026-03-04T10:15:00+01:00',
    });
    expect(new Date(answer.result.events[0]!.instant!).toISOString()).toBe('2026-03-04T09:15:00.000Z');
    expect(fetcher).toHaveBeenCalledOnce();
    const requested = new URL(String(fetcher.mock.calls[0]![0]));
    expect(requested.origin + requested.pathname).toBe('https://global.cainiao.com/global/detail.json');
    expect(requested.searchParams.get('mailNos')).toBe(number);
  });

  it('extracts the complete identifier from prose and links on unknown hosts', () => {
    expect(parseTrackingInput(`Tracking number: ${number}`)).toMatchObject({
      carrier: 'aliexpress', trackingNumber: number, confidence: 'high', source: 'text',
    });
    expect(parseTrackingInput(`https://example.com/parcel/${number}`)).toMatchObject({
      carrier: 'aliexpress', trackingNumber: number, confidence: 'high', source: 'link',
    });
    expect(parseTrackingInput(`Parcel reference: XY${number}`).carrier).not.toBe('aliexpress');
  });

  it('routes the CNFR numbers of the same series to Cainiao', () => {
    expect(parseTrackingInput('cnfr 0000000000001 hd')).toMatchObject({ carrier: 'aliexpress', confidence: 'high' });
  });

  it("routes Maersk eCommerce's numbers for Cainiao to Cainiao, and no other client's", () => {
    for (const value of ['1MCAINIXX0000000001', '1mcainixx 00 0000 0001']) {
      expect(detectCarrierMatch(value)).toMatchObject({ carrier: 'aliexpress', confidence: 'high', candidates: ['aliexpress'] });
    }
    for (const value of ['1MCAINIXX000000001', '1MCAINIXX00000000001', '1MCAINIXY0000000001', '1MSPRDNAB0000000001']) {
      expect(detectCarrierMatch(value).candidates, value).not.toContain('aliexpress');
    }
  });

  it('routes CNG numbers to Cainiao, not to a postcode-ending Colis Privé number', () => {
    for (const value of ['CNG00123456789012', 'cng 99000000000001']) {
      expect(detectCarrierMatch(value)).toMatchObject({ carrier: 'aliexpress', confidence: 'high', candidates: ['aliexpress'] });
    }
    for (const value of ['CNG0012345678901', 'CNG001234567890123', 'CNH00123456789012', 'CNGA0123456789012']) {
      expect(detectCarrierMatch(value).confidence, value).not.toBe('high');
    }
  });

  it.each(['DOFR999999999980HD', 'DOFR00000000000001HD', 'DOFR9999999999980HU', 'DOGB0000000000001HD',
    'CNFR999999999980HD', 'CNFR0000000000001HU'])(
    'leaves unsupported format %s unresolved', (value) => {
      expect(detectCarrierMatch(value).candidates).not.toContain('aliexpress');
    },
  );
});

describe('partner numbers Cainiao follows', () => {
  // AliExpress shows the buyer SDA's waybill while the parcel is still on Cainiao's leg.
  const waybill = '000D99999980F';
  // Recognition asks the day after the fixture's last scan on Cainiao's local clock.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-02T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  function fetcherKnownTo(cainiao: boolean, poste = false) {
    return vi.fn<typeof fetch>((input) => Promise.resolve(new Response(JSON.stringify(
      String(input).startsWith('https://global.cainiao.com/')
        ? { ...inTransit, module: [cainiao ? { ...inTransit.module[0], mailNo: waybill, destCountry: 'Italy' }
          : { mailNo: waybill, mailNoSource: 'EXTERNAL', detailList: [] }] }
        : poste ? { idTracciatura: waybill, esitoRicerca: '3', tipoSpedizione: 'P', listaMovimenti: [{
          statoLavorazione: 'la spedizione è in transito presso il Centro di lavorazione Internazionale',
          dataOra: Date.now() - 3_600_000, luogo: 'Test Depot',
        }] }
          : { idTracciatura: waybill, esitoRicerca: '2', listaMovimenti: [] },
    ), { headers: { 'Content-Type': 'application/json' } })));
  }

  it('asks Cainiao beside Poste Italiane about an SDA waybill and files it under the one that knows it', async () => {
    expect(detectCarrierMatch(waybill)).toEqual({
      carrier: 'unknown', confidence: 'low', candidates: ['aliexpress', 'poste-italiane'], preferred: [],
    });
    expect(recognitionAskedCarriers(waybill)).toEqual(['poste-italiane', 'aliexpress']);
    const fetcher = fetcherKnownTo(true);
    const tracker = createTracker({ fetcher, providers: [] });
    await expect(tracker.recognize(waybill)).resolves.toMatchObject({
      carrier: 'aliexpress', choices: [], asked: ['poste-italiane', 'aliexpress'], unanswered: [],
    });
    await expect(tracker.track({ number: waybill })).resolves.toMatchObject({
      carrier: 'aliexpress', source: 'aliexpress', result: { status: 'in_transit' },
    });
  });

  it('files a waybill both know under AliExpress and proposes Poste Italiane as its delivery carrier', async () => {
    const tracker = createTracker({ fetcher: fetcherKnownTo(true, true), providers: [] });
    await expect(tracker.recognize(waybill)).resolves.toMatchObject({ carrier: 'aliexpress', choices: [] });
    await expect(tracker.track({ number: waybill })).resolves.toMatchObject({
      carrier: 'aliexpress', source: 'aliexpress', result: { destination_country_name: 'Italy' },
      handoff: { carrier: 'poste-italiane', number: waybill, basis: 'reference', confirmed: true, result: { status: 'in_transit' } },
    });
  });

  it('files a waybill only Poste Italiane knows under Poste Italiane', async () => {
    await expect(createTracker({ fetcher: fetcherKnownTo(false, true), providers: [] }).recognize(waybill))
      .resolves.toMatchObject({ carrier: 'poste-italiane', choices: [] });
  });

  it('leaves the waybill without a carrier when neither knows it', async () => {
    await expect(createTracker({ fetcher: fetcherKnownTo(false), providers: [] }).recognize(waybill)).resolves.toEqual({
      choices: [], asked: ['poste-italiane', 'aliexpress'], unanswered: [],
    });
  });

  describe('GOFO GFUS waybills, which Cainiao follows for AliExpress parcels', () => {
    const gfus = 'GFUS00000000000001';
    const delivered = JSON.parse(readFileSync(new URL('../gofo/fixtures/delivered.json', import.meta.url), 'utf8')) as {
      data: { success: Record<string, unknown>[] };
    };
    // GOFO's answer before its first scan: the label alone.
    const labelled = (() => {
      const shipment = delivered.data.success[0]!;
      const list = shipment.trackEventList as Record<string, unknown>[];
      const label = list[list.length - 1]!;
      return { ...delivered, data: { ...delivered.data, success: [{ ...shipment, status: 'Label Created', trackEventCount: 1,
        lastTrackEvent: label, trackEventList: [label] }] } };
    })();
    const cainiaoMoving = { ...inTransit, module: [{ ...inTransit.module[0], mailNo: gfus, destCountry: 'USA' }] };
    const cainiaoUnknown = { ...inTransit, module: [{ mailNo: gfus, mailNoSource: 'EXTERNAL', detailList: [] }] };
    const fetcher = (gofo: unknown, cainiao: unknown) => vi.fn<typeof fetch>((input) => Promise.resolve(new Response(
      JSON.stringify(String(input).startsWith('https://global.cainiao.com/') ? cainiao : gofo),
      { headers: { 'Content-Type': 'application/json' } })));
    const asked = (calls: ReturnType<typeof fetcher>) => calls.mock.calls
      .map(([input]) => String(input).startsWith('https://global.cainiao.com/') ? 'aliexpress' : 'gofo');

    it("names GOFO, which issues them, and keeps Cainiao as an origin beside it", () => {
      expect(detectCarrierMatch(gfus)).toEqual({
        carrier: 'gofo', confidence: 'high', candidates: ['gofo'], preferred: [], origins: ['aliexpress'],
      });
      expect(parseTrackingInput(`gfus 0000 0000 0000 01`)).toMatchObject({ carrier: 'gofo', confidence: 'high', origins: ['aliexpress'] });
      expect(recognitionAskedCarriers(gfus)).toEqual([]);
      // Cainiao's own numbers and another carrier's alone list no origin.
      expect(detectCarrierMatch('CNG00000000000001')).not.toHaveProperty('origins');
      expect(detectCarrierMatch('GF0000000000001')).not.toHaveProperty('origins');
      // UniUni's UUSC numbers, which Cainiao follows from China on AliExpress parcels, likewise.
      expect(detectCarrierMatch('UUSC999999999901')).toEqual({
        carrier: 'uniuni', confidence: 'high', candidates: ['uniuni'], preferred: [], origins: ['aliexpress'],
      });
      expect(recognitionAskedCarriers('UUSC999999999901')).toEqual([]);
      // J&T Express Mexico's JMX waybills, which Cainiao follows from China on AliExpress parcels, likewise, beside 360Lion.
      expect(detectCarrierMatch('JMX999999999901')).toEqual({
        carrier: 'j-and-t-mx', confidence: 'high', candidates: ['j-and-t-mx'], preferred: [], origins: ['aliexpress', '360lion'],
      });
      expect(recognitionAskedCarriers('JMX999999999901')).toEqual([]);
      // J&T's other countries' waybills and JMX with another length list no AliExpress origin.
      expect(detectCarrierMatch('JMX99999999990').origins ?? []).not.toContain('aliexpress');
      expect(detectCarrierMatch('JTC999999999901').origins ?? []).not.toContain('aliexpress');
    });

    it("files one Cainiao follows under AliExpress while GOFO shows only the label, proposing GOFO", async () => {
      const calls = fetcher(labelled, cainiaoMoving);
      await expect(createTracker({ fetcher: calls, providers: [] }).track({ number: gfus })).resolves.toMatchObject({
        carrier: 'aliexpress', source: 'aliexpress', handoff: { carrier: 'gofo', number: gfus, confirmed: true },
      });
      expect(asked(calls)).toEqual(['gofo', 'aliexpress', 'gofo']);
    });

    it("keeps GOFO's label when Cainiao does not know the number", async () => {
      const calls = fetcher(labelled, cainiaoUnknown);
      const answer = await createTracker({ fetcher: calls, providers: [] }).track({ number: gfus });
      expect(answer).toMatchObject({ carrier: 'gofo', source: 'gofo', result: { current_stage: 'registered' } });
      expect(answer.attempts.map(({ source, kind }) => `${source} ${kind}`)).toEqual(['gofo ok', 'aliexpress not_found']);
    });

    it("asks only GOFO once it has scanned the parcel, or when the user picks it", async () => {
      const scanned = fetcher(delivered, cainiaoMoving);
      await expect(createTracker({ fetcher: scanned, providers: [] }).track({ number: gfus }))
        .resolves.toMatchObject({ carrier: 'gofo', source: 'gofo', result: { status: 'delivered' } });
      expect(asked(scanned)).toEqual(['gofo']);
      const picked = fetcher(labelled, cainiaoMoving);
      await expect(createTracker({ fetcher: picked, providers: [] }).track({ number: gfus, carrier: 'gofo' }))
        .resolves.toMatchObject({ carrier: 'gofo', source: 'gofo' });
      expect(asked(picked)).toEqual(['gofo']);
    });
  });

  describe('GOFO Italy GFIT waybills, which Cainiao follows for AliExpress parcels', () => {
    const gfit = 'GFIT00000000000019';
    const delivered = JSON.parse(readFileSync(new URL('../gofo-it/fixtures/delivered.json', import.meta.url), 'utf8')) as {
      data: Record<string, unknown>[];
    };
    // GOFO Italy's answer before its first scan: the label alone.
    const labelled = (() => {
      const shipment = delivered.data[0]!;
      const list = shipment.trackEventList as Record<string, unknown>[];
      const label = list[list.length - 1]!;
      return { ...delivered, data: [{ ...shipment, status: 'Label Created', trackEventCount: 1, lastTrackEvent: label, trackEventList: [label] }] };
    })();
    const cainiaoMoving = { ...inTransit, module: [{ ...inTransit.module[0], mailNo: gfit, destCountry: 'Italy' }] };
    const fetcher = (gofo: unknown, cainiao: unknown) => vi.fn<typeof fetch>((input) => Promise.resolve(new Response(
      JSON.stringify(String(input).startsWith('https://global.cainiao.com/') ? cainiao : gofo),
      { headers: { 'Content-Type': 'application/json' } })));
    const asked = (calls: ReturnType<typeof fetcher>) => calls.mock.calls
      .map(([input]) => String(input).startsWith('https://global.cainiao.com/') ? 'aliexpress' : 'gofo-it');

    it('names GOFO Italy, which issues them, and keeps Cainiao as an origin beside it', () => {
      expect(detectCarrierMatch(gfit)).toEqual({
        carrier: 'gofo-it', confidence: 'high', candidates: ['gofo-it'], preferred: [], origins: ['aliexpress'],
      });
      expect(recognitionAskedCarriers(gfit)).toEqual([]);
      // A failing check digit, the thirteen-digit series and another country's GOFO waybills list no origin.
      for (const number of ['GFIT00000000000018', 'GFIT0000000000001', 'CIIT00000000000019', 'GFES00000000000019']) {
        expect(detectCarrierMatch(number).origins ?? [], number).not.toContain('aliexpress');
      }
    });

    it('files one Cainiao follows under AliExpress while GOFO Italy shows only the label, and asks only GOFO Italy once it has scanned it', async () => {
      const calls = fetcher(labelled, cainiaoMoving);
      await expect(createTracker({ fetcher: calls, providers: [] }).track({ number: gfit })).resolves.toMatchObject({
        carrier: 'aliexpress', source: 'aliexpress', handoff: { carrier: 'gofo-it', number: gfit, confirmed: true },
      });
      expect(asked(calls)).toEqual(['gofo-it', 'aliexpress', 'gofo-it']);
      const scanned = fetcher(delivered, cainiaoMoving);
      await expect(createTracker({ fetcher: scanned, providers: [] }).track({ number: gfit }))
        .resolves.toMatchObject({ carrier: 'gofo-it', source: 'gofo-it', result: { status: 'delivered' } });
      expect(asked(scanned)).toEqual(['gofo-it']);
    });
  });

  describe('SpeedX SPX numbers, which Cainiao follows for AliExpress parcels', () => {
    const spx = 'SPXAAA999999999980';
    const delivered = readFileSync(new URL('../speedx/fixtures/delivered.rsc', import.meta.url), 'utf8');
    // SpeedX's reply before its first scan: the shipment's oldest event, the label, alone.
    const labelled = delivered.split('\n').map((line) => {
      const at = line.indexOf('"events":[');
      if (at < 0) return line;
      const start = at + '"events":'.length;
      let depth = 0;
      let end = start;
      for (; end < line.length; end++) {
        if (line[end] === '[') depth++;
        if (line[end] === ']' && --depth === 0) break;
      }
      const events = JSON.parse(line.slice(start, end + 1)) as unknown[];
      return line.slice(0, start) + JSON.stringify(events.slice(-1)) + line.slice(end + 1);
    }).join('\n').replaceAll('SPXAAA000000000000000001', spx);
    const scanned = delivered.replaceAll('SPXAAA000000000000000001', spx);
    const cainiaoMoving = { ...inTransit, module: [{ ...inTransit.module[0], mailNo: spx, destCountry: 'USA' }] };
    const cainiaoUnknown = { ...inTransit, module: [{ mailNo: spx, mailNoSource: 'EXTERNAL', detailList: [] }] };
    const fetcher = (speedx: string, cainiao: unknown) => vi.fn<typeof fetch>((input) => Promise.resolve(
      String(input).startsWith('https://global.cainiao.com/')
        ? new Response(JSON.stringify(cainiao), { headers: { 'Content-Type': 'application/json' } })
        : new Response(speedx, { headers: { 'Content-Type': 'text/x-component' } })));
    const asked = (calls: ReturnType<typeof fetcher>) => calls.mock.calls
      .map(([input]) => String(input).startsWith('https://global.cainiao.com/') ? 'aliexpress' : 'speedx');

    it('names SpeedX and keeps Cainiao as an origin for the twelve-digit shape only', () => {
      expect(detectCarrierMatch(spx)).toEqual({
        carrier: 'speedx', confidence: 'high', candidates: ['speedx'], preferred: [], origins: ['aliexpress'],
      });
      expect(recognitionAskedCarriers(spx)).toEqual([]);
      // The eighteen-digit numbers may be other shippers' and list no AliExpress origin.
      expect(detectCarrierMatch('SPXLAX999999999999999980')).toMatchObject({ carrier: 'speedx', confidence: 'high' });
      expect(detectCarrierMatch('SPXLAX999999999999999980').origins ?? []).not.toContain('aliexpress');
    });

    it('files one Cainiao follows under AliExpress while SpeedX shows only the label, proposing SpeedX', async () => {
      const calls = fetcher(labelled, cainiaoMoving);
      await expect(createTracker({ fetcher: calls, providers: [] }).track({ number: spx })).resolves.toMatchObject({
        carrier: 'aliexpress', source: 'aliexpress', handoff: { carrier: 'speedx', number: spx, confirmed: true },
      });
      expect(asked(calls)).toEqual(['speedx', 'aliexpress', 'speedx']);
    });

    it("keeps SpeedX's label when Cainiao does not know the number", async () => {
      const calls = fetcher(labelled, cainiaoUnknown);
      const answer = await createTracker({ fetcher: calls, providers: [] }).track({ number: spx });
      expect(answer).toMatchObject({ carrier: 'speedx', source: 'speedx', result: { current_stage: 'registered' } });
      expect(answer.attempts.map(({ source, kind }) => `${source} ${kind}`)).toEqual(['speedx ok', 'aliexpress not_found']);
    });

    it('asks only SpeedX once it has scanned the parcel', async () => {
      const calls = fetcher(scanned, cainiaoMoving);
      await expect(createTracker({ fetcher: calls, providers: [] }).track({ number: spx }))
        .resolves.toMatchObject({ carrier: 'speedx', source: 'speedx', result: { status: 'delivered' } });
      expect(asked(calls)).toEqual(['speedx']);
    });
  });

  it('names AliExpress for AP and fourteen digits, a Cainiao reference no other carrier prints', () => {
    for (const value of ['AP00000000000001', 'ap 0000 0000 0000 01']) {
      expect(detectCarrierMatch(value), value).toMatchObject({ carrier: 'aliexpress', confidence: 'high' });
    }
  });

  it('names AliExpress for CNBR and eleven digits, the Cainiao reference of a parcel to Brazil', () => {
    for (const value of ['CNBR00000000001', 'cnbr 000 0000 0001']) {
      expect(detectCarrierMatch(value), value).toMatchObject({ carrier: 'aliexpress', confidence: 'high', candidates: ['aliexpress'] });
    }
  });

  it('names AliExpress for AECA and fourteen digits, its reference for a parcel to Canada', () => {
    for (const value of ['AECA00009999999990', 'aeca 0000 9999 9999 90']) {
      expect(detectCarrierMatch(value), value).toMatchObject({ carrier: 'aliexpress', confidence: 'high', candidates: ['aliexpress'] });
    }
  });

  it.each(['CNUSUP00000000001', 'CNMEX0000000001', 'CACAINIAO00000000001',
    'RLV00000001', 'RLDW00000001', 'JNCN000000000001', 'ECSC00AARO00000001', 'PA0000000001', 'F00000000000001',
    '9C0000I000001', '9C0000J999980', 'RTZ5P00D99999980', 'FMP5P00D99999980', 'APT5P00D99999980', '6947889999999980', 'SH999999999980PE', 'ZB999LGG9999999980'])('asks Cainiao about %s', (value) => {
    expect(detectCarrierMatch(value)).toMatchObject({ carrier: 'unknown', confidence: 'low', preferred: [] });
    expect(recognitionAskedCarriers(value)).toContain('aliexpress');
  });

  it.each(['AP0000000000001', 'AP000000000000001', 'AP0000000000000A', 'CNES00000000001', 'RL00000001', 'PA1000000001', 'F10000000000001', '9C0000A000001', '1C0000J000001', '3C0000J000001',
    'RTZ5P00D0000001', 'RTZ0P00D00000001', 'RTZ5X00D00000001', 'RTX5P00D00000001', '5P00D00000001',
    'FMP5P00D0000001', 'FMP1UW1AAAAAAAAA', 'APT5P00D0000001', 'APT0P00D00000001', 'APX5P00D00000001', 'GFUS0000000000001', 'GFUS000000000000001', 'GFFR00000000000019',
    'AECA0000999999999', 'AECA000099999999901', 'AEUS00009999999990', 'AECA0000999999999A',
    '694788999999998', '69478899999999801', '6947879999999980',
    'SH99999999998PE', 'SH9999999999980PE', 'SH999999999980CL', 'SX999999999980PE',
    'ZB999LGG999999998', 'ZB99LGG9999999980', 'ZB999LGX9999999980', 'ZBA99LGG9999999980', 'ZB999LGG99999999801'])(
    'does not suggest AliExpress for %s', (value) => {
      expect(detectCarrierMatch(value).candidates).not.toContain('aliexpress');
    },
  );
});

describe('Blue Express order numbers of Cainiao parcels to Chile', () => {
  it('asks Cainiao beside Blue Express for the numbers of that series, and nothing near them', () => {
    expect(detectCarrierMatch('3799999991')).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(recognitionAskedCarriers('3799999991', { countryHint: 'CL' })).toEqual(expect.arrayContaining(['blue-express', 'aliexpress']));
    // Another check digit, and the same check outside the series.
    for (const other of ['3799999992', '3699999995', '3999999990']) {
      expect(detectCarrierMatch(other).candidates, other).not.toContain('aliexpress');
    }
  });

  it('files a number Blue Express knows too under AliExpress, and leaves one DHL Express knows too to the user', () => {
    const settled = (...known: string[]) => settleRecognition(recognitionCandidates('3799999991', { countryHint: 'CL' }).map((candidate) =>
      ({ ...candidate, status: known.includes(candidate.carrier) ? 'known' : 'unknown', lastActivityAt: known.includes(candidate.carrier) ? '2026-12-30T10:00:00Z' : null })),
    new Date('2027-01-01T12:00:00Z'));
    expect(settled('aliexpress', 'blue-express')).toEqual({ carrier: 'aliexpress', choices: [] });
    expect(settled('aliexpress')).toEqual({ carrier: 'aliexpress', choices: [] });
    expect(settled('dhl-express')).toEqual({ carrier: 'dhl-express', choices: [] });
    expect(settled('dhl-express', 'aliexpress')).toEqual({ choices: ['dhl-express', 'aliexpress'] });
  });

  it('proposes Blue Express for the last mile in Chile under the same number', () => {
    expect(deliveryHandoff('aliexpress', '3799999991', { status: 'in_transit', destination_country_name: 'Chile' }))
      .toMatchObject({ carrier: 'blue-express', number: '3799999991' });
  });
});
