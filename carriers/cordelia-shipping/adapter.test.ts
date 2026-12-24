import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { parseTracking } from './parser.js';
import numbers from './numbers.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const bill = numbers.records[0]!.number;
const equipment = numbers.records[1]!.number;

it.each([
  ['bill', bill, 'app/bltracking/bltracingweb?blno=', '2026-10-08T06:10'],
  ['container', equipment, 'api/byContainer/websearchContainerDtl?contno=', '2026-07-19T09:07'],
])('checks the exact %s and keeps its actual equipment movements', async (name, number, endpoint, latest) => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(fixture(name)));
  const tracker = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
  const result = await tracker.track({ number });

  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    `https://erp.cordelialine.com/cordelia/${endpoint}${number}`, expect.any(Object),
  );
  expect(result).toMatchObject({
    last_status_text: 'Empty container received from consignee', last_update_local: latest, status: 'delivered',
  });
  expect(result.events?.map(event => event.provider_code)).toEqual(['RVC', 'STC', 'DHF']);
  expect(result.events?.[0]).toMatchObject({ stage: 'delivered' });
});

it('gives the consignee a bill prints, without the contacts after the address', () => {
  const read = (consigneeAddr: string, blId = bill) => parseTracking(
    JSON.stringify({ ...JSON.parse(fixture('bill')) as object, blPopUpDetails: { blId, consigneeAddr } }), bill, false);
  const address = 'SAMPLE TRADING CO LLC <br>PLOT: 000-0, SAMPLE STREET<br>SAMPLE TOWN, PO BOX: 00000, SAMPLELAND';
  const contacts = '<br>CONTACT PERSON: MR SAMPLE CONTACT<br>TEL: +000 0 000 0000<br>EMAIL: someone@sample.example';
  const result = read(address + contacts);
  expect(result).toMatchObject({ receiver_name: 'SAMPLE TRADING CO LLC',
    receiver_address: 'PLOT: 000-0, SAMPLE STREET\nSAMPLE TOWN, PO BOX: 00000, SAMPLELAND' });
  expect(JSON.stringify(result)).not.toMatch(/SAMPLE CONTACT|000 0000|sample\.example/);
  expect(viewerText(result)).not.toMatch(/SAMPLE TRADING|SAMPLE STREET/);
  expect(read(address).receiver_address).toBe(result.receiver_address);
  for (const line of ['ATTN: MR SAMPLE CONTACT', 'MOB: +000 0 000 0000', 'PH 000 0000', 'PIC: SAMPLE CONTACT', 'GSTIN: 00SAMPLE PAN: SAMPLE', 'IEC: 0000000000']) {
    expect(read(`${address}<br>${line}`).receiver_address, line).toBe(result.receiver_address);
  }
  // A bill to order has no consignee yet.
  for (const none of [read(address, 'ANOTHER-BILL'), read(''), read('TO ORDER'), read('TO THE ORDER OF SAMPLE BANK<br>SAMPLE STREET')]) {
    expect(none).not.toHaveProperty('receiver_name');
    expect(none).not.toHaveProperty('receiver_address');
  }
});

it('distinguishes a missing bill, a rejected container and a reference mismatch', () => {
  expect(() => parseTracking(fixture('missing-bill'), bill, false)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  expect(() => parseTracking(fixture('invalid-container'), equipment, true)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  expect(() => parseTracking(fixture('bill'), equipment, false)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  expect(parseTracking(fixture('bill').replace('"noOfCon": 1', '"noOfCon": 2'), bill, false))
    .toMatchObject({ summary_only: true, events: [], last_status_text: 'Empty container received from consignee' });
});
