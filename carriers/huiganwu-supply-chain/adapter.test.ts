import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../yinghui/fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; HttpOnly';
const page = () => new Response(shared('list.html').replaceAll('YHGJWL9999S998', UNKNOWN),
  { headers: { 'content-type': 'text/html;charset=utf-8', 'set-cookie': SESSION } });
const xml = (body: string) => new Response(body, { headers: { 'content-type': 'text/xml;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(page())
  .mockResolvedValueOnce(xml(shared('not-found.xml').replaceAll('YHGJWL9999S997', UNKNOWN)));

describe('Huiganwu Supply Chain', () => {
  it('takes the forwarder’s names, its own ending of the line’s numbers and reads the number out of a link to its tracker', () => {
    for (const name of ['Huiganwu Supply Chain', 'HUIGANWU', '汇赣武', '南昌汇赣武供应链有限公司']) expect(carrierIdFromName(name), name).toBe('huiganwu-supply-chain');
    expect(detectCarrierMatch('EYT9999999999HGW')).toMatchObject({ carrier: 'huiganwu-supply-chain', confidence: 'high' });
    for (const other of [UNKNOWN, 'EYT9999999999SZ', 'EYT9999999999HWU', 'EYT999999999HGW']) expect(detectCarrierMatch(other).carrier, other).not.toBe('huiganwu-supply-chain');
    expect(parseTrackingInput(`http://fjq.kingtrans.net/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'huiganwu-supply-chain' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://fjq.kingtrans.net/WebTrack?action=list', 'POST'], ['http://fjq.kingtrans.net/WebTrack?action=repeat', 'POST'],
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF' } });
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('waits for the tracker’s answer about a waybill it does not have, and asks once more when the first read hangs', async () => {
    const clock = fakeBudgetClock();
    const after = (ms: number, reply: () => Response): typeof fetch => (_input, init) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(reply()), ms);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal!.reason); }, { once: true });
    });
    const unknown = () => xml(shared('not-found.xml').replaceAll('YHGJWL9999S997', UNKNOWN));
    const slow = vi.fn<typeof fetch>().mockImplementationOnce(after(1_000, page)).mockImplementationOnce(after(23_000, unknown));
    await expect(clock.settle(adapter(environment(slow)).track({ number: UNKNOWN }))).rejects.toMatchObject({ kind: 'not_found' });
    expect(slow).toHaveBeenCalledTimes(2);
    const hung = vi.fn<typeof fetch>().mockImplementationOnce(after(90_000, page))
      .mockImplementationOnce(after(1_000, page)).mockImplementationOnce(after(1_000, unknown));
    await expect(clock.settle(adapter(environment(hung)).track({ number: UNKNOWN }))).rejects.toMatchObject({ kind: 'not_found' });
    expect(hung).toHaveBeenCalledTimes(3);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads its own rows whatever centre they name, and USPS’s after them as USPS does', async () => {
    const rows: [date: string, place: string, text: string, stage: string][] = [
      ['2026-05-20 14:10:00', 'SAMPLE TOWN, ST 00000', 'Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 2:10 pm on May 20, 2026 in SAMPLE TOWN, ST 00000.', 'delivered'],
      ['2026-05-20 07:10:00', 'SAMPLE TOWN, ST 00000', 'Out for Delivery', 'out_for_delivery'],
      ['2026-05-19 22:45:00', 'SAMPLE ST DISTRIBUTION CENTER', 'In Transit to Next Facility', 'in_transit'],
      ['2026-05-19 10:00:00', 'US', 'The Shipment has been mailed and is awaiting scanning', 'in_transit'],
      ['2026-05-18 18:00:00', 'SAMPLE ST DISTRIBUTION CENTER', 'Accepted at USPS Facility', 'in_transit'],
      ['2026-05-18 09:00:00', 'US', 'The Shipment is being processed at the overseas warehouse', 'in_transit'],
      ['2026-05-17 09:00:00', 'US', 'The Shipment has arrived at the overseas warehouse for processing', 'in_transit'],
      ['2026-05-16 09:00:00', 'US', 'Customs clearance', 'customs'],
      ['2026-05-15 08:45:00', 'US', 'Arrived at airport of destination', 'in_transit'],
      ['2026-05-14 01:00:00', 'China', 'Depart from the airport in China', 'in_transit'],
      ['2026-05-13 09:00:00', 'China', 'China, arriving at the international airport to abroad', 'in_transit'],
      ['2026-05-12 10:00:00', 'China', 'Airport processing center, The shipment leaving the processing center【Airport processing center】', 'in_transit'],
      ['2026-05-11 09:00:00', 'Sample City', 'Sample City Processing Center, Leaving the collection point 【Sample City Processing Center】', 'in_transit'],
      ['2026-05-10 16:00:00', 'Sample City', 'Sample City processing center has received, the shipment arrived at the processing center', 'accepted'],
      ['2026-05-09 17:38:04', '', 'Shipment information received', 'registered'],
    ];
    const record = (from: number) => `<?xml version="1.0" encoding="UTF-8"?><xdoc><xout><track index="0" billid="${UNKNOWN}" newbillid="${UNKNOWN}" transbillid="" countryEn="UNITED STATES">${rows.slice(from)
      .map(([date, place, text], index) => `<trackitem index="trackitem_0_${index}" sdate="${date}" place="${place}" intro="${text.replaceAll('>', '&gt;')}" />`).join('')}</track></xout></xdoc>`;
    const read = async (from = 0) => finishAdapterAnswer('huiganwu-supply-chain', await adapter(environment(vi.fn<typeof fetch>()
      .mockResolvedValueOnce(page()).mockResolvedValueOnce(xml(record(from))))).track({ number: UNKNOWN }));
    const result = await read();
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events!.map((event) => [event.stage, event.stage_source])).toEqual(rows.map(([, , , stage]) => [stage, 'carrier_map']));
    // USPS's acceptance is a hand-over on the way, not the parcel's first.
    await expect(read(4)).resolves.toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    for (const [, , description, stage] of rows) {
      expect(statusMapAnswer({ carrier: 'huiganwu-supply-chain', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'huiganwu-supply-chain', providerCode: null, description: 'USPS electronic receipt of item for mailing' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'huiganwu-supply-chain', providerCode: null, description: 'A row nobody has seen' })).toEqual({ kind: 'unknown' });
  });
});
