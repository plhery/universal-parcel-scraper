import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { EXPRESSWEB_BOUND, EXPRESSWEB_EVENTS, EXPRESSWEB_HEADER } from '../gsm-nton/expressweb.js';
import gsmNton from '../gsm-nton/numbers.json' with { type: 'json' };
import { adapter, normalizePanstarExpressNumber, panstarExpressTrackingUrl } from './adapter.js';

// A made-up bill; GSM NtoN's public sample lends the platform's replies, under this bill.
const NUMBER = 'PIEXTEST0051';
const SAMPLE = gsmNton.records[0]!.number;

type Reply = Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../gsm-nton/fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const HEADER = fixture(`header-${SAMPLE}`);
const EVENTS = fixture(`events-${SAMPLE}`);

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The tracker answering each service with the given reply. */
const tracker = (replies: { bound: () => Response; header?: () => Response; events?: () => Response }) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => {
    if (String(url) === EXPRESSWEB_BOUND) return replies.bound();
    if (String(url) === EXPRESSWEB_HEADER && replies.header) return replies.header();
    if (String(url) === EXPRESSWEB_EVENTS && replies.events) return replies.events();
    throw new Error(`unexpected request ${String(url)}`);
  });
const formOf = (init: RequestInit | undefined) => new URLSearchParams(String(init?.body));

describe('PanStar International Express', () => {
  it('takes its names, claims no shape and reads the bill out of a link to its tracing page', () => {
    for (const name of ['PanStar International Express', 'PIEX', '팬스타국제특송']) expect(carrierIdFromName(name), name).toBe('panstar-express');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('panstar-express');
    expect(parseTrackingInput(`http://expressweb.co.kr/member/loginTracing.do?fwdCode=PANE&bound=OI&langCode=KOR&DeliveryCode=CJ&HBLNO=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'panstar-express' });
    expect(parseTrackingInput(`http://expressweb.co.kr/member/loginTracing.do?fwdCode=gexp&bound=ALL&langCode=KOR&HBLNO=${NUMBER}`))
      .toMatchObject({ carrier: 'gsm-nton' });
    expect(panstarExpressTrackingUrl(` ${NUMBER.toLowerCase()} `))
      .toBe(`http://expressweb.co.kr/member/loginTracing.do?fwdCode=PANE&bound=ALL&langCode=KOR&HBLNO=${NUMBER}`);
  });

  it('asks expressWeb under its forwarder code and reads the platform’s rows', async () => {
    const fetcher = tracker({
      bound: () => json({ data: { HBLNO: NUMBER, bound: 'AI', seq: 1 } }),
      header: () => json({ data: { ...(HEADER.data as Reply), HBLNO: NUMBER } }),
      events: () => json(EVENTS),
    });
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'KR' });
    expect(carrier(fetcher)).toMatchObject({ id: 'panstar-express', recordsSteps: true, steps: ['direct', 'retry'] });
    const [bound, header] = fetcher.mock.calls.map(([, init]) => init!);
    expect(JSON.parse(formOf(bound).get('params')!)).toEqual({ DeliveryCode: '', HBLNO: NUMBER, PONO: '', REFNO: '', tableTag: 'ALL', fwdCode: 'PANE' });
    expect(JSON.parse(formOf(header).get('params')!)).toMatchObject({ HBLNO: NUMBER, tableTag: 'AI', fwdCode: 'PANE' });
  });

  it('reads a bill the forwarder does not hold as not found, and another bill as no answer', async () => {
    await expect(carrier(tracker({ bound: () => json({ data: 'null' }) })).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(tracker({ bound: () => json({ data: { HBLNO: `${NUMBER}9`, bound: 'AI', seq: 1 } }) })).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGHIJ', 'A1', 'A1'.repeat(11)]) {
      expect(() => normalizePanstarExpressNumber(number), number).toThrow('Enter the PanStar International Express bill number');
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
