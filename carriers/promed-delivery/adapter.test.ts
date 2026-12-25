import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TENANT } from './adapter.js';
import { ecourierAdapter, ecourierUrl, ecourierWallClock, readEcourierPage } from './ecourier.js';

// The order number of the archived page, and a made-up one in the software's letters and digits.
const ORDER = '4041977';
const NUMBER = 'ZZ40404';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'latin1');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The page a tracking link opens, then the Quick Track form's answer.
const site = (linked: string, answered: string) => vi.fn<typeof fetch>(async (_input, init) =>
  reply(init?.method === 'POST' ? answered : linked));

describe('ProMed Delivery on e-Courier', () => {
  it('claims no shape', () => {
    expect(detectCarrierMatch(ORDER).candidates ?? []).not.toContain('promed-delivery');
  });

  it('reads the order a tracking link opens, its activity newest first on the courier\'s wall clocks', async () => {
    const fetcher = site(fixture('delivered.html'), '');
    const result = await adapter(environment(fetcher)).track({ number: ` ${ORDER} ` });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2020-10-22T12:51:36',
    });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2020-10-22T12:51:36', 'PodSign', undefined],
      ['2020-10-22T12:51:36', 'Delivered', 'delivered'],
      ['2020-10-22T12:51:31', 'Suplemental POD', undefined],
      ['2020-10-22T12:50:56', 'PodSign', undefined],
      ['2020-10-22T08:35:16', 'PickedUp', 'accepted'],
      ['2020-10-22T08:35:16', 'Dispatch', 'registered'],
      ['2020-10-19T21:33:06', 'Arrive Hub', 'in_transit'],
    ]);
    expect(result).toMatchObject({ delivery_note: 'Left At Door Res.', receiver_address: 'Sample City, CA', service_name: 'Economy', weight_kg: 7.235 });
    expect(viewerText(result)).not.toMatch(/Left At Door|Sample City/);
    // The signer's cell counts the signature images; notes name drivers and manifests by number.
    expect(result).not.toHaveProperty('signed_by');
    expect(JSON.stringify(result)).not.toMatch(/Manifest|Driver/);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [`https://promeddel.e-courier.com/promeddel/home/Wizard_tracking.asp?UserGUID=&Tracking=${ORDER}`, 'GET'],
    ]);
  });

  it('names who signed when the signer\'s cell holds a name', () => {
    const page = fixture('delivered.html').replace(/(<b>Signed By<\/b><\/td><td[^>]*>\s*)1/, '$1SAMPLE SIGNER');
    const read = readEcourierPage(page, ORDER, TENANT);
    expect(read).toMatchObject({ kind: 'order', result: { signed_by: 'SAMPLE SIGNER' } });
    if (read.kind === 'order') expect(viewerText(read.result)).not.toMatch(/SAMPLE SIGNER/);
  });

  it('reads the milestones when the order lists no activity', () => {
    const page = fixture('delivered.html').replace(/<table[^>]*>\s*<tr class=TrackingColor1>\s*<td colspan=5><font class=standard><big><b>Shipment Activity[\s\S]*?<\/table>/, '');
    const read = readEcourierPage(page, ORDER, TENANT);
    expect(read.kind).toBe('order');
    if (read.kind !== 'order') return;
    expect(read.result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2020-10-22T12:51:00', 'Delivered'],
      ['2020-10-22T08:35:00', 'Dispatched'],
      ['2020-10-22T08:35:00', 'Picked Up'],
      ['2020-10-18T18:02:00', 'Ordered'],
      ['2020-10-18T18:02:00', 'Ready'],
    ]);
    expect(read.result.current_stage).toBe('delivered');
  });

  it('expects an order on its way on the day it is due by', () => {
    // An order on its way shows "Due By" where a delivered one shows its delivery.
    const due = (clock: string, wording = 'PickedUp') => {
      const page = fixture('delivered.html').replace(/(<td[^>]*>(?:<[^>]+>)*)Delivered((?:<[^>]+>)*<\/td>)/, '$1Due By$2')
        .replace(/10\/22\/2020\s+12:51PM(?:&nbsp;|\s)*PST/, clock).replaceAll(/>(?:Delivered|PodSign|Suplemental POD)&nbsp;</g, `>${wording}<`);
      const read = readEcourierPage(page, ORDER, TENANT);
      return read.kind === 'order' ? [read.result.current_stage, read.result.expected_delivery] : [read.kind];
    };
    expect(due('10/23/2020 5:00PM PST')).toEqual(['accepted', '2020-10-23']);
    // A day already passed, a value that is no clock, and an order that came back.
    for (const none of ['10/21/2020 5:00PM PST', '2/30/2021 5:00PM PST', 'Call', '']) expect(due(none), none).toEqual(['accepted', null]);
    expect(due('10/23/2020 5:00PM PST', 'Delivered')).toEqual(['delivered', null]);
  });

  it('asks the form when the link shows nothing or another order, and reads its answer', async () => {
    const fetcher = site(fixture('silent.html'), fixture('not-found.html'));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found', message: 'ProMed Delivery has no order under this number' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method, String(init?.body ?? '')])).toEqual([
      [ecourierUrl(TENANT, NUMBER), 'GET', ''],
      ['https://promeddel.e-courier.com/promeddel/home/Wizard_tracking.asp?UserGUID=', 'POST', `Type=BTrack&Tracking=${NUMBER}`],
    ]);
    expect((fetcher.mock.calls[1]![1]!.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded');

    await expect(adapter(environment(site(fixture('delivered.html'), fixture('not-found.html')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(site(fixture('silent.html'), fixture('delivered.html').replace(`<b>${ORDER}</b>`, `<b>${NUMBER}</b>`))))
      .track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
  });

  it('leaves another order, a list or silence unread', async () => {
    await expect(adapter(environment(site(fixture('delivered.html'), fixture('delivered.html')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'ProMed Delivery showed another order for this number' });
    await expect(adapter(environment(site(fixture('silent.html'), fixture('silent.html')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'ProMed Delivery answered without a result' });
  });

  it('asks a courier\'s further accounts in turn, and finds nothing only when none has the order', async () => {
    const branched = ecourierAdapter({ ...TENANT, branches: ['promedbranch'] });
    // Each account answers by its own pages: the first has no order, the branch has it, or nothing, or says nothing.
    const accounts = (branch: string) => vi.fn<typeof fetch>(async (input, init) => {
      if (!String(input).startsWith('https://promedbranch.')) return reply(fixture(init?.method === 'POST' ? 'not-found.html' : 'silent.html'));
      return reply(init?.method === 'POST' ? branch : fixture('silent.html'));
    });
    const found = accounts(fixture('delivered.html').replace(`<b>${ORDER}</b>`, `<b>${NUMBER}</b>`));
    await expect(branched(environment(found)).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(found.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [ecourierUrl(TENANT, NUMBER), 'GET'], [ecourierUrl(TENANT), 'POST'],
      ['https://promedbranch.e-courier.com/promedbranch/home/Wizard_tracking.asp?UserGUID=&Tracking=ZZ40404', 'GET'],
      ['https://promedbranch.e-courier.com/promedbranch/home/Wizard_tracking.asp?UserGUID=', 'POST'],
    ]);
    await expect(branched(environment(accounts(fixture('not-found.html')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found', message: 'ProMed Delivery has no order under this number' });
    await expect(branched(environment(accounts(fixture('silent.html')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate', message: 'ProMed Delivery answered without a result' });
  });

  it('reads a browser check as a challenge and other pages or statuses as failures', async () => {
    await expect(adapter(environment(site('<html><head><title>Just a moment...</title></head></html>', ''))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(site('<html><body>Maintenance</body></html>', ''))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(adapter(environment(site(fixture('delivered.html').slice(0, 9000), ''))).track({ number: ORDER }))
      .rejects.toMatchObject({ kind: 'schema' });
    const broken = vi.fn<typeof fetch>(async () => reply('<html>Server Error</html>', 500));
    await expect(adapter(environment(broken)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('reads the page\'s clocks as wall clocks', () => {
    expect(ecourierWallClock('10/22/2020 12:51:36 PM', 'x')).toBe('2020-10-22T12:51:36');
    expect(ecourierWallClock('1/2/2021 12:05AM PST', 'x')).toBe('2021-01-02T00:05:00');
    for (const value of ['13/01/2020 1:00 PM', '2/30/2020 1:00 PM', '2/3/2020 13:00 PM', '2020-01-01 10:00']) {
      expect(() => ecourierWallClock(value, 'x'), value).toThrow();
    }
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ABCDEFGH', 'A1', 'A1'.padEnd(31, 'B')]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
