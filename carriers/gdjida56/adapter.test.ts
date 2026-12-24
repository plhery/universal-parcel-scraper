import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lanqiaoPageLookupUrl, normalizeLanqiaoPageNumber, parseLanqiaoPage } from '../xmlxswl/lanqiaoPage.js';
import { adapter, GDJIDA56 } from './adapter.js';
import { gdjida56Stage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const delivered = fixture('delivered.json');
const notFound = fixture('not-found.txt');
const number = numbers.records[0]!.number;
const UNKNOWN = '2000000017';
const parse = (body: string, raw = number) => parseLanqiaoPage(body, raw, GDJIDA56);
const tracker = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
  userAgent: 'SyntheticHost/1.0' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('Jida Logistics numbers', () => {
  it('takes a waybill number in digits', () => {
    expect(normalizeLanqiaoPageNumber(' 230-1987 ', GDJIDA56.provider)).toBe(number);
    for (const raw of ['1234', 'JD2301987', `${number}/x`, '1'.repeat(19)]) {
      expect(() => normalizeLanqiaoPageNumber(raw, GDJIDA56.provider)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Jida Logistics on Lanqiao\'s tracking platform', () => {
  it('sends the lookup the firm\'s page sends, under its company id, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(delivered));
    const instance = tracker(fetcher);
    expect(instance).toMatchObject({ id: 'gdjida56', steps: ['direct', 'retry'], recordsSteps: true });
    const result = await instance.track({ number }, { budgetMs: 5000 });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lanqiaoPageLookupUrl('85253', number));
    expect(String(url)).toBe(`https://www.1008656.com/index.aspx?do=waybill&id=85253&keyword=${number}`);
    expect(init).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '办理提货', last_update: null, last_update_local: '2023-04-05', expected_delivery: null,
    });
  });

  it('reads the example newest first, each row dated by its day, with who signed', () => {
    const result = parse(delivered);
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2023-04-05', '杏坛', '办理提货', 'delivered'],
      ['2023-04-05', undefined, '快件到达 【【SX】宿迁宿城北京路店】', 'in_transit'],
      ['2023-04-04', undefined, '快件由【【SX】徐州沙集中转场】发往了【【SX】宿迁宿城北京路店】', 'in_transit'],
      ['2023-04-04', undefined, '快件到达 【【SX】徐州沙集中转场】', 'in_transit'],
      ['2023-04-04', undefined, '快件由【【SX】淮安中转场】发往了【【SX】徐州沙集中转场】', 'in_transit'],
      ['2023-04-03', undefined, '快件到达 【【SX】淮安中转场】', 'in_transit'],
      ['2023-04-02', undefined, '快件由【【SX】佛山枢纽】发往了【【SX】淮安中转场】', 'in_transit'],
      ['2023-04-02', '杏坛', '分流出库', 'in_transit'],
      ['2023-04-01', '杏坛', '开单入库', 'accepted'],
    ]);
    expect(result.signed_by).toBe('某某');
    expect(viewerText(result)).not.toMatch(/签收人|某某/);
    // Synthetic: a signer written in other ways is read too, and a phone is dropped.
    const body = JSON.stringify({ track: [{ billdate: '2023/4/5', content: '【杏坛】办理提货；签收人：某某 13800000000' }] });
    expect(parse(body).events).toEqual([expect.objectContaining({ location: '杏坛', description: '办理提货' })]);
    expect(parse(body).signed_by).toBe('某某');
    expect(viewerText(parse(body))).not.toMatch(/某某/);
    expect(JSON.stringify(parse(body))).not.toContain('13800000000');
  });

  it('stages every recorded wording', () => {
    for (const entry of statuses.entries) expect(gdjida56Stage(entry.wording.replaceAll('…', '【某地】'))?.stage).toBe(entry.stage);
  });

  it('reads the platform\'s notice for an unknown number as not found, and another number\'s notice as inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(notFound));
    await expect(tracker(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parse(notFound)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('does not take a changed reply or a verification page for a missing shipment', async () => {
    expect(() => parse(delivered.replace('2023/4/3', '昨天'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse('<html><head><title>500 Internal Server Error</title></head></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
    const challenged = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('<html><body>cf-turnstile</body></html>'));
    await expect(tracker(challenged).track({ number })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockResolvedValueOnce(reply('', 302));
    await expect(tracker(moved).track({ number })).rejects.toMatchObject({ kind: 'transport' });
  });
});
