import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, DOORA_PAGE, dooraLookup, DooraTracker, lmsStage, normalizeDooraNumber, parseDooraReply, parseLmsTrackingPage } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
// The public number the found page answers for.
const PUBLIC = 'DR1000194990';
const NUMBER = 'DR1234567890';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** A page in the tracker's layout: its search box and scan table, with rows as the LMS draws them. */
const page = (rows: string, number = NUMBER) => `<input type="text" id="search_no" class="form-control" name="search_no" value="${number}" maxlength="20" />
<table class="table contentstable"><tr height="30" align="center" bgcolor="#e0e0e0"><th class="text-center">No.</th><th class="text-center">Date</th>
<th class="text-center">Time</th><th class="text-center">Area</th><th class="text-center">Status</th><th class="text-center">Status(KOR)</th>
<th class="text-center">Remarks</th>
</tr>${rows}</table>`;
const row = (index: number, date: string, time: string, area: string, status: string, korean = '', flag = '') =>
  `<tr height='50' bgcolor='#FFFFFF' align='center' id = 'tr${index}'><input type='hidden' name='change_tr_color' value=${flag}><td style="font-size: 100%;">${index}</td>`
  + `<td>${date}</td><td>${time}</td><td>${area}</td><td>${status}</td><td>${korean}</td><td onclick="$('#remark_${index}').show()">-</td></tr>\n`
  + `<tr style='display:none;' id='remark_${index}'><td style='padding:15px' colspan=8>Seoul</td></tr>`;

describe('Doora Logistics pages', () => {
  it('reads the public number’s scans newest first on their wall clocks', () => {
    const result = parseDooraReply(found, PUBLIC.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage ?? null])).toEqual([
      ['2017-05-23T12:21:00', 'Delivered', 'Philippines', 'delivered'],
      ['2017-05-22T01:48:00', 'Out for delivery', 'Philippines', 'out_for_delivery'],
      ['2017-05-20T04:50:00', 'Out for delivery', 'Philippines', 'out_for_delivery'],
      ['2017-05-19T07:59:00', 'Out for delivery', 'Philippines', 'out_for_delivery'],
      ['2017-05-19T05:32:00', 'Arrived at Station', 'Philippines', 'in_transit'],
      ['2017-05-18T19:51:00', 'Data Handling', 'Philippines', 'in_transit'],
      ['2017-05-15T22:00:00', 'Onboard', 'Korea', 'in_transit'],
      ['2017-05-15T14:50:00', 'Shipment picked up', 'Korea', 'accepted'],
      ['2017-05-11T10:41:00', 'Shipping Scheduled', 'Korea', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2017-05-23T12:21:00', expected_delivery: null });
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ sender_name: 'Al**ea', receiver_name: 'Mic**************iza', weight_kg: 2.11, delivery_carrier: 'raf-ph' });
    // The partner tracks the parcel by Doora's own number.
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(viewerText(result)).not.toContain('Mic*');
    expect(JSON.stringify(result)).not.toMatch(/wgt|Manila|820/);
  });

  it('reads the delivery partner’s own number, and leaves out a partner it does not know', () => {
    const handed = (name: string, number: string) => parseDooraReply(found.replace(/showHandedOverInfo\([^)]*\)/, `showHandedOverInfo('example.com', '${name}', '', '${number}')`), PUBLIC);
    expect(handed('Yamato', '4000 0000 0001')).toMatchObject({ delivery_carrier: 'yamato', delivery_tracking_number: '400000000001' });
    const unknown = handed('Sample Partner', '400000000001');
    expect(unknown).toMatchObject({ delivery_tracking_number: '400000000001' });
    expect(unknown).not.toHaveProperty('delivery_carrier');
  });

  it('skips flagged and repeated rows, keeps a day without a time and reads the archived layout', () => {
    const rows = row(1, '2026.03.02', '09:30', 'Korea', 'Shipping Scheduled', '배송 예약') + row(2, '2026.03.04', '', 'Korea', 'Onboard', '출항')
      + row(3, '2026.03.04', '', 'Korea', 'Onboard', '출항') + row(4, '2026.03.06', '08:00', 'Japan', 'Delivered', '배송완료', '1');
    expect(parseDooraReply(page(rows), NUMBER).events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-04', 'Onboard'], ['2026-03-02T09:30:00', 'Shipping Scheduled']]);
    // The LMS once left its rows open and named the flag change_tr_val.
    const archived = `<tr height='50' id = 'tr1'><input type='hidden' name='change_tr_val' value=><td>1</td><td>2026.03.02</td><td>09:30</td><td>Korea</td>`
      + `<td>Out for delivery</td><td>배송출발</td><td>Seoul</td><tr height='50' id = 'tr2'><input type='hidden' name='change_tr_val' value=><td>2</td>`
      + '<td>2026.03.02</td><td>15:10</td><td>Korea</td><td></td><td>배송완료</td><td></td>';
    expect(parseDooraReply(page(archived), NUMBER)).toMatchObject({ last_status_text: '배송완료',
      events: [{ local_time: '2026-03-02T15:10:00', description: '배송완료', location: 'Korea' }, { local_time: '2026-03-02T09:30:00', stage: 'out_for_delivery' }] });
  });

  it('reads the unregistered answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseDooraReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [found, '<b>Fatal error</b>: Uncaught PDOException: SQLSTATE[42000]']) {
      expect(() => parseDooraReply(body, NUMBER), body.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a table of flagged rows as without history, and other pages as schema errors', () => {
    expect(() => parseDooraReply(page(row(1, '2026.03.02', '09:30', 'Korea', 'Delivered', '', '1')), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', page('').replace('Status(KOR)', 'Status'), page(''), page(row(1, 'soon', '09:30', 'Korea', 'Delivered')),
      page(row(1, '2026.02.30', '09:30', 'Korea', 'Delivered')), page(row(1, '2026.03.02', '25:00', 'Korea', 'Delivered')),
      page(`<tr id='tr1'><td>1</td><td>2026.03.02</td></tr>`)]) {
      expect(() => parseDooraReply(body, NUMBER), body.slice(-200)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads EFS Asia’s tenant of the same LMS under its own name', () => {
    expect(() => parseLmsTrackingPage(missing, NUMBER, 'EFS Asia')).toThrow(expect.objectContaining({ kind: 'not_found', provider: 'EFS Asia' }));
  });

  it('records the statuses seen, with their stages', () => {
    for (const { wording, stage } of statuses.entries) expect(lmsStage(wording)?.stage, wording).toBe(stage);
  });

  it('takes 5 to 20 letters, digits and hyphens with a digit', () => {
    expect(normalizeDooraNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    expect(normalizeDooraNumber('REF-2026 0001')).toBe('REF-20260001');
    for (const other of ['DR12', 'DOORALOGISTICS', `${NUMBER},${NUMBER}`, 'DR/1234567890', '1'.repeat(21)]) {
      expect(() => normalizeDooraNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Doora Logistics', 'DOORA LOGISTICS CO., LTD.', '두라로지스틱스']) expect(carrierIdFromName(name), name).toBe('doora-logistics');
    expect(detectCarrierMatch(PUBLIC).candidates ?? []).not.toContain('doora-logistics');
  });
});

describe('Doora Logistics tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([dooraLookup(number), DOORA_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new DooraTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the page the site opens and reads its answers', async () => {
    expect(dooraLookup(NUMBER)).toBe(`https://lms.doora.co.kr/script/users/tracking.php?mode=search&search_no=${NUMBER}`);
    await expect(tracker(html(found), PUBLIC).tracker.fetch(PUBLIC)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
