import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { lmsStage } from '../doora-logistics/adapter.js';
import { adapter, EFS_PAGE, efsLookup, EfsTracker, normalizeEfsNumber, numberLmsRows, parseEfsReply } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
// The synthetic page's number, and the invented one the live not-found page answers for.
const NUMBER = 'EF1000000001';
const UNKNOWN = 'EF1234567890';
const html = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** A page in the tracker's layout: its search box and scan table, with rows as EFS's install draws them. */
const page = (rows: string, number = NUMBER) => `<input type="text" id="search_no" name="search_no" value="${number}" maxlength="30" />
<table width="100%" cellspacing="1" cellpadding="3" border="0" bgcolor="#929699"><tr height="30" align="center" bgcolor="#e0e0e0">
<th class="text-center" >No.</th><th class="text-center" >Date</th><th class="text-center" >Time</th><th class="text-center">Area</th>
<th class="text-center" >Status</th><th class="text-center">Status(KOR)</th><th class="text-center" >Remarks</th>
</tr>${rows}</table>`;
const row = (index: number, date: string, time: string, area: string, status: string, korean = '', remark = '-') =>
  `<tr height='50' bgcolor='${index % 2 ? '#FFFFFF' : '#fefafa'}' align='center'><td style="font-size: 100%;">${index}</td>`
  + `<td>${date}</td><td>${time}</td><td>${area}</td><td>${status}</td><td>${korean}</td><td>${remark}</td></tr>\n`;

describe('EFS Asia pages', () => {
  it('reads the scans newest first on their wall clocks, with the names, the weight and who signed', () => {
    const result = parseEfsReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage ?? null])).toEqual([
      ['2026-03-07T13:20:00', 'Delivered', 'Japan', 'delivered'],
      ['2026-03-07', 'Out for delivery', 'Japan', 'out_for_delivery'],
      ['2026-03-06T08:15:00', 'Arrived at Station', 'Japan', 'in_transit'],
      ['2026-03-04T22:00:00', 'Onboard', 'Korea', 'in_transit'],
      ['2026-03-03T14:50:00', 'Shipment picked up', 'Korea', 'accepted'],
      ['2026-03-02T09:30:00', 'Shipping Scheduled', 'Korea', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-07T13:20:00', expected_delivery: null });
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ sender_name: 'Syn*****Shop', receiver_name: 'Exa*****Recipient', signed_by: 'Ta***', weight_kg: 0.85 });
    expect(viewerText(result)).not.toMatch(/Exa\*|Ta\*/);
    expect(JSON.stringify(result)).not.toMatch(/SHOP-ORDER|wgt|Osaka|Signed/);
  });

  it('numbers only the shown rows of cells that have no id, as Doora’s install numbers them', () => {
    const numbered = numberLmsRows(page(row(1, '2026.03.02', '09:30', 'Korea', 'Onboard') + row(2, '2026.03.03', '10:00', 'Japan', 'Delivered')));
    expect([...numbered.matchAll(/<tr\b[^>]*>/gi)].map(([tag]) => /\bid='([^']*)'/.exec(tag)?.[1] ?? null)).toEqual([null, 'tr1', 'tr2']);
    const doora = "<tr height='50' id = 'tr7'><td>7</td><td>2026.03.02</td></tr><tr style='display:none;' id='remark_7'><td colspan=8>Seoul</td></tr>";
    expect(numberLmsRows(page(doora))).toBe(page(doora));
    expect(numberLmsRows(missing)).toBe(missing);
  });

  it('reads the unregistered answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseEfsReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found', provider: 'EFS Asia' }));
    for (const body of [found.replace(`value="${NUMBER}"`, 'value="EF1000000002"'), '<b>Fatal error</b>: Uncaught PDOException: SQLSTATE[42000]']) {
      expect(() => parseEfsReply(body, NUMBER), body.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads rows without a status as without history, and other pages as schema errors', () => {
    expect(() => parseEfsReply(page(row(1, '2026.03.02', '09:30', 'Korea', '')), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', page('').replace('Status(KOR)', 'Status'), page(''), page(row(1, 'soon', '09:30', 'Korea', 'Delivered')),
      page(row(1, '2026.02.30', '09:30', 'Korea', 'Delivered')), page(row(1, '2026.03.02', '25:00', 'Korea', 'Delivered')),
      page(`<tr bgcolor='#FFFFFF'><td>1</td><td>2026.03.02</td></tr>`)]) {
      expect(() => parseEfsReply(body, NUMBER), body.slice(-200)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('records the statuses seen, with the stages the LMS reading gives them', () => {
    for (const { wording, stage } of statuses.entries) expect(lmsStage(wording)?.stage, wording).toBe(stage);
  });

  it('takes 5 to 30 letters, digits and hyphens with a digit', () => {
    expect(normalizeEfsNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    expect(normalizeEfsNumber('REF-2026 0001')).toBe('REF-20260001');
    for (const other of ['EF12', 'EFSASIA', `${NUMBER},${NUMBER}`, 'EF/1234567890', '1'.repeat(31)]) {
      expect(() => normalizeEfsNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['EFS Asia', 'EFS Co., Ltd.', '이에프에스', 'EFS Korea']) expect(carrierIdFromName(name), name).toBe('efs-asia');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('efs-asia');
  });
});

describe('EFS Asia tracker', () => {
  const tracker = (reply: () => Response, number = NUMBER) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([efsLookup(number), EFS_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new EfsTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the page the tracker’s links open and reads its answers', async () => {
    expect(efsLookup(NUMBER)).toBe(`https://web.efs.asia/script/users/tracking.php?mode=search&search_no=${NUMBER}`);
    await expect(tracker(html(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(html(missing), UNKNOWN).tracker.fetch(UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(html(missing), UNKNOWN);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(html('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(html('', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(html('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
