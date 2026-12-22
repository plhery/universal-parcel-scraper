import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseHualeiPage, parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, RunbailTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };
import { RUNBAIL, RUNBAIL_ORIGIN, splitRunbailRow } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which `track.json` and `page.html` answer; the unknown number is made up.
const NUMBER = numbers.records[0]!.number;
const POSTAL = 'RV578608441CN';
const UNKNOWN = 'A000000000000017';
const READ_AT = Date.parse('2026-11-29T00:00:00Z');
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, type = 'text/html;charset=UTF-8') => new Response(body, { headers: { 'Content-Type': type } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Runbai numbers', () => {
  it('takes the names Kuaidi100 and the tracker give the firm', () => {
    for (const name of ['Runbai International Logistics', '润百国际物流', '润百特货']) expect(carrierIdFromName(name), name).toBe('runbail');
  });

  it('offers no rule for the shipper’s reference, and leaves the registered number to China Post', () => {
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('runbail');
    expect(detectCarrierMatch(POSTAL)).toMatchObject({ carrier: 'china-post', confidence: 'high' });
  });
});

describe('Runbai tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number and reads the line to Brazil and back', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('track.json')));
      const result = await new RunbailTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase());
      expect(fetcher).toHaveBeenCalledOnce();
      expect(String(fetcher.mock.calls[0]![0])).toBe(`${RUNBAIL_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
      expect(result).toMatchObject({
        current_stage: 'returned', current_stage_source: 'carrier_map', destination_country: 'BR',
        canonical_tracking_number: POSTAL, service_name: '巴西邮路小包', last_update: '2022-05-10T00:46:11+08:00',
      });
      expect(result).not.toHaveProperty('delivery_carrier');
      // Two records of the order row, written apart, count once.
      expect(result.events).toHaveLength(27);
      expect(result.events?.every((event) => event.stage)).toBe(true);
      const row = (description: string) => result.events?.find((event) => event.description === description);
      expect(row('货物电子信息已经收到')).toMatchObject({ stage: 'registered', time: '2021-08-10T14:39:20+08:00' });
      expect(row('到达收货点')).toMatchObject({ stage: 'accepted', provider_code: 'ARRIVAL', location: '深圳' });
      // China Post's acceptance without its courier and his phone.
      expect(row('【深圳国际大宗处理中心】已收寄')).toMatchObject({ stage: 'in_transit', time: '2021-08-11T21:44:17+08:00' });
      expect(JSON.stringify(result)).not.toMatch(/揽投员|电话|13800000000/);
      // Correios's rows without their page's markup, their letters back; those in Brazil keep their wall clock.
      expect(row('Objeto em trânsito - por favor aguarde')).toMatchObject({ time: '2021-08-12T01:07:00+08:00' });
      expect(row('Liberado sem tributação. Aguardando pagamento do despacho postal'))
        .toMatchObject({ stage: 'customs', local_time: '2021-08-31T10:44:00', location: 'CURITIBA / PR' });
      expect(row('Aguardando pagamento do despacho postal até 01/10/2021')).toMatchObject({ stage: 'customs' });
      expect(row('Prazo de pagamento encerrado. Objeto em análise de destinação')).toMatchObject({ stage: 'exception' });
      expect(JSON.stringify(result.events)).not.toMatch(/<!--|MostarLink|CPF|Informar|\?\?/);
      expect(row('到达寄达地')).toMatchObject({ local_time: '2021-08-26T06:57:00', location: '库里提巴' });
      expect(row('到达寄达地')).not.toHaveProperty('time');
      // The way back from Brazil.
      expect(row('离开境外出口互换局(尚未抵达中国邮政)')).toMatchObject({ stage: 'returned', local_time: '2022-03-15T15:20:00' });
      expect(row('送交进口海关')).toMatchObject({ stage: 'customs', time: '2022-04-17T09:10:22+08:00' });
      expect(row('到达【广州江高处理班】（经转）')).toMatchObject({ stage: 'returned', location: '广州市' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the recipient, from the interface’s consignee fields or the page’s recipient column', () => {
    const payload = JSON.parse(fixture('track.json'));
    Object.assign(payload[0].data[0], { consignee_name: 'Recipient Placeholder', consignee_address: 'Rua Placeholder 1', consignee_postcode: '80000-000' });
    expect(parseHualeiTrack(payload, NUMBER, RUNBAIL, READ_AT)).toMatchObject({ receiver_name: 'Recipient Placeholder', receiver_address: 'Rua Placeholder 1, 80000-000' });
    const html = fixture('page.html');
    expect(html).toContain('Recipient Placeholder');
    const page = parseHualeiPage(html, NUMBER, RUNBAIL, READ_AT);
    expect(page).toMatchObject({ current_stage: 'returned', canonical_tracking_number: POSTAL, destination_country: 'BR', receiver_name: 'Recipient Placeholder' });
    expect(page.events).toHaveLength(27);
    expect(JSON.stringify(page)).not.toMatch(/13800000000|<!--/);
  });

  it('settles the interface’s no-row answer with the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('unknown.json')))
      .mockResolvedValueOnce(reply(fixture('page-unknown.html')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${RUNBAIL_ORIGIN}/trackIndex.htm`);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(String(fetcher.mock.calls[1]![1]!.body)).toBe(`documentCode=${UNKNOWN}%0D%0A`);
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('unknown.json')))
      .mockResolvedValueOnce(reply(fixture('page-unknown.html')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('track.json')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'A1', `${NUMBER},${UNKNOWN}`, 'A'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page as a challenge and a changed reply as a failure, never as not found', async () => {
    const block = vi.fn<typeof fetch>().mockResolvedValue(reply('<html><head><title>Just a moment...</title></head><body></body></html>'));
    await expect(adapter(environment(block)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const changed = vi.fn<typeof fetch>().mockResolvedValue(reply('{"ack":"true","data":[]}'));
    await expect(adapter(environment(changed)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(reply('[{"ack":"false","message":"系统繁忙"}]'));
    await expect(adapter(environment(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const another = JSON.parse(fixture('track.json'));
    Object.assign(another[0].data[0], { referenceNumber: UNKNOWN });
    const other = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(another)));
    await expect(adapter(environment(other)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('cuts China Post’s courier and phone and Correios’s page markup from a row', () => {
    expect(splitRunbailRow('【某某邮件处理中心】已收寄,揽投员:收寄1,电话:13800000000', '深圳市'))
      .toEqual({ content: '【某某邮件处理中心】已收寄', location: '深圳市' });
    expect(splitRunbailRow('Objeto saiu para entrega ao destinatário <!-- CPF OEC - 01 --> Informar n? do documento', 'CURITIBA / PR').content)
      .toBe('Objeto saiu para entrega ao destinatário');
    expect(splitRunbailRow('Objeto em tr?nsito - por favor aguarde de Unidade A em X para Unidade B em Y', '').content)
      .toBe('Objeto em trânsito - por favor aguarde');
    expect(splitRunbailRow('Synthetic wording', '').content).toBe('Synthetic wording');
  });

  it('maps every row it has written, takes Correios’s own stage for its other wordings, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, normalizeStatusWording('到达【某某处理中心】（经转）'))).toBe('in_transit');
    expect(statusMap.stage(null, normalizeStatusWording('Objeto entregue ao destinatário'))).toBe('delivered');
    expect(statusMap.stage(null, normalizeStatusWording('Aguardando pagamento do despacho postal até 31/12/2026'))).toBe('customs');
    expect(statusMapAnswer({ carrier: 'runbail', providerCode: null, description: '离开境外出口互换局(尚未抵达中国邮政)' }))
      .toEqual({ kind: 'mapped', stage: 'returned' });
    expect(statusMapAnswer({ carrier: 'runbail', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://rb.hlsz56.com:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['rb.hlsz56.com'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});
