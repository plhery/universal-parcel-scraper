import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { blazorApp, HUB_TOKEN, htmlFrames, invocation, join, render, started, writeBatch, type AppOptions } from '../../core/testing/blazor.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, TRANSNATUR_HUB, TRANSNATUR_TRACKER, TransnaturTracker, transnaturPageUrl } from './adapter.js';
import { normalizeTransnaturNumber, parseTransnatur, transnaturPageState } from './parser.js';
import { transnaturStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const SHIPMENT = 'ZZZZ00000001';
const UNKNOWN = 'ZZZZ00000009';
const POLL = `${TRANSNATUR_HUB}?id=${HUB_TOKEN}`;

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

/** The body's root component holding the page's component, which renders the fragment in a region. */
function pageBatch(html: string): Uint8Array {
  const page = htmlFrames(html);
  return writeBatch({
    frames: [
      { type: 'element', name: 'div', length: 4 }, { type: 'attribute', name: 'class', value: 'app' }, { type: 'capture' },
      { type: 'component', length: 1, id: 1 },
      { type: 'region', length: page.length + 1 }, ...page,
    ],
    diffs: [{ componentId: 0, edits: [{ type: 1, sibling: 0, reference: 0 }] }, { componentId: 1, edits: [{ type: 1, sibling: 0, reference: 4 }] }],
  });
}

/** The page's component rendering another fragment in place of the one it showed. */
function replaceBatch(html: string): Uint8Array {
  const page = htmlFrames(html);
  return writeBatch({ frames: [{ type: 'region', length: page.length + 1 }, ...page],
    diffs: [{ componentId: 1, edits: [{ type: 2, sibling: 0 }, { type: 1, sibling: 0, reference: 0 }] }] });
}

const attach = () => invocation('JS.AttachComponent', [0, 'app']);
const opened = (page: string) => join(attach(), render(2, pageBatch(fixture(page))), started());

/** The portal: the page's shell, the hub's negotiation, a queue of long-poll answers and the messages the adapter sends. */
const hub = ({ shell = () => new Response(fixture('shell.html'), { headers: { 'Content-Type': 'text/html' } }), ...options }: AppOptions) =>
  blazorApp({ app: TRANSNATUR_TRACKER, page: `${TRANSNATUR_TRACKER}track/`, shell, ...options });

describe('TransNatur HTTP adapter', () => {
  it('opens the tracking page’s circuit over long polling, through the supplied transport, and closes it', async () => {
    const { fetcher, requests, sent, texts } = hub({ polls: [opened('shipment.html')] });
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TransnaturTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' zzzz 0000 0001 '))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    const page = `${TRANSNATUR_TRACKER}track/${SHIPMENT}/`;
    expect(requests).toEqual([`GET ${page}`, `POST ${TRANSNATUR_HUB}/negotiate?negotiateVersion=1`, `GET ${POLL}`, `POST ${POLL}`,
      `GET ${POLL}`, `POST ${POLL}`, `GET ${POLL}`, `POST ${POLL}`, `DELETE ${POLL}`]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    }
    expect(texts).toEqual(['{"protocol":"blazorpack","version":1}\u001e']);
    // ASP.NET Core 8's start takes both components without their keys, and the component state the shell lacks.
    expect(sent).toEqual([
      [1, {}, '0', 'StartCircuit', [TRANSNATUR_TRACKER, page, '[{"type":"server","sequence":0,"descriptor":"U3ludGhldGljSGVhZA/BB=="},'
        + '{"type":"server","sequence":1,"descriptor":"U3ludGhldGljRGVzY3JpcHRvcg+AA=="}]', '']],
      [1, {}, null, 'OnRenderCompleted', [2, null]],
    ]);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'transnatur', step: 'direct', outcome: 'ok' }));
    expect(transnaturPageUrl(SHIPMENT)).toBe(page);
  });

  it('keeps each step’s wall clock and place, newest first', async () => {
    const { fetcher } = hub({ polls: [opened('shipment.html')] });
    const result = await carrier(fetcher).track({ number: SHIPMENT });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'SCHEDULED FOR DELIVERY', last_update: null, last_update_local: '2026-03-09T09:00:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.stage, event.description, event.location ?? null])).toEqual([
      ['2026-03-09T09:00:00', 'in_transit', 'SCHEDULED FOR DELIVERY', 'France'],
      ['2026-03-07T04:00:00', 'in_transit', 'AGENT\'S TERMINAL DEPARTURE', 'BORDEAUX, France'],
      ['2026-03-06T16:30:00', 'in_transit', 'AGENT\'S TERMINAL ARRIVAL', 'BORDEAUX, France'],
      // The repeated departure is kept once.
      ['2026-03-04T23:00:00', 'in_transit', 'TRANSNATUR TERMINAL DEPARTURE', 'PATERNA, Spain'],
      ['2026-03-02T21:00:00', 'in_transit', 'TRANSNATUR TERMINAL ARRIVAL', 'PATERNA, Spain'],
      ['2026-03-02T15:30:00', 'registered', 'SCHEDULED FOR PICK UP', null],
      ['2026-03-02T15:00:00', 'registered', 'FILE OPENED', null],
      ['2026-03-02T10:00:00', 'accepted', 'PICKED UP', 'Spain'],
    ]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).not.toHaveProperty('history_truncated');
  });

  it('reads the steps on Madrid’s clock and the office’s late file as no step back, through the tracker', async () => {
    const { fetcher } = hub({ polls: [opened('shipment.html')] });
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: SHIPMENT, carrier: 'transnatur' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'transnatur', source: 'transnatur', result: { current_stage: 'in_transit' } });
    expect(answer.result.events.at(-1)).toMatchObject({ local_time: '2026-03-02T10:00:00', time: '2026-03-02T10:00:00+01:00', stage: 'accepted' });
    expect(answer.result.events.find((event) => event.description === 'FILE OPENED')).toMatchObject({ stage: 'in_transit' });
  });

  it('waits out the loading grid, then reads the unknown-number alert', async () => {
    const { fetcher, requests } = hub({ polls: [opened('loading.html'), render(3, replaceBatch(fixture('not-found.html')))] });
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(requests.filter((request) => request === `GET ${POLL}`)).toHaveLength(4);
    expect(requests.at(-1)).toBe(`DELETE ${POLL}`);
  });

  it('reads the alert once the page has opened, not while it loads', async () => {
    const { fetcher, requests } = hub({ polls: [join(attach(), render(2, pageBatch(fixture('not-found.html')))), started()] });
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(requests.filter((request) => request === `GET ${POLL}`)).toHaveLength(4);
  });

  it('reads another alert as a failure, not a missing parcel', async () => {
    const other = fixture('not-found.html').replace('Invalid reference', 'Service unavailable');
    const { fetcher } = hub({ polls: [join(attach(), render(2, pageBatch(other)), started())] });
    await expect(carrier(fetcher).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('binds the page to the requested number through its header', async () => {
    const { fetcher } = hub({ polls: [opened('shipment.html')] });
    await expect(carrier(fetcher).track({ number: 'ZZZZ00000002' })).rejects.toMatchObject({ kind: 'indeterminate' });
    const unknown = hub({ polls: [opened('not-found.html')] });
    await expect(carrier(unknown.fetcher).track({ number: SHIPMENT })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('reads a changed shell as a schema failure', async () => {
    const { fetcher } = hub({ polls: [], shell: () => new Response('<html><title>Transnatur</title></html>') });
    await expect(carrier(fetcher).track({ number: SHIPMENT })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('asks nothing for a number the tracker could not look up', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ZZZZZZZZ', 'ZZ001', `ZZ${'0'.repeat(40)}`, 'ZZZZ/0000001', 'ZZZZ_00000001']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: SHIPMENT }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeTransnaturNumber(' zzzz-0000 0001 ')).toBe(SHIPMENT);
  });
});

describe('TransNatur page', () => {
  const page = (change: (html: string) => string = (html) => html) => change(fixture('shipment.html'));

  it('tells the loading grid from an answer', () => {
    expect(transnaturPageState(fixture('loading.html'))).toBe('pending');
    expect(transnaturPageState('')).toBe('pending');
    expect(transnaturPageState(fixture('shipment.html'))).toBe('shipment');
    expect(transnaturPageState(fixture('not-found.html'))).toBe('not_found');
    const empty = fixture('loading.html').replace('<div class="rz-datatable-loading"></div>', '')
      .replace('colspan="2"></td>', 'colspan="2">No records to display.</td>');
    expect(transnaturPageState(empty)).toBe('empty');
    expect(() => parseTransnatur(empty, UNKNOWN)).toThrow(NoHistoryError);
  });

  it('marks a paged history as truncated, since the grid opens on its oldest page', () => {
    const paged = page((html) => html.replace('</table>', '</table><div class="rz-pager rz-unselectable-text"><a class="rz-pager-next">2</a></div>'));
    expect(parseTransnatur(paged, SHIPMENT)).toMatchObject({ current_stage: 'in_transit', history_truncated: true });
  });

  it('rejects a page it cannot read for certain', () => {
    expect(() => parseTransnatur(page((html) => html.replace('04/03/2026', '31/02/2026')), SHIPMENT)).toThrow(/invalid step time/);
    expect(() => parseTransnatur(page((html) => html.replace('10:00', '1:00')), SHIPMENT)).toThrow(/invalid step time/);
    expect(() => parseTransnatur(page((html) => html.replace('21:00', '24:00')), SHIPMENT)).toThrow(/invalid step time/);
    expect(() => parseTransnatur(page((html) => html.replace('>PICKED UP<', '><')), SHIPMENT)).toThrow(/without wording/);
    expect(() => parseTransnatur(page((html) => html.replace(/<td role="gridcell">/, '<td role="gridcell"></td><td role="gridcell">')), SHIPMENT))
      .toThrow(/changed history row/);
    expect(() => parseTransnatur(page((html) => html.replace(`Shipment ${SHIPMENT}`, 'Tracking')), SHIPMENT)).toThrow(/without its shipment/);
    expect(() => parseTransnatur(page((html) => html + html), SHIPMENT)).toThrow(/more than one shipment/);
  });
});

describe('TransNatur status vocabulary', () => {
  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMapAnswer({ carrier: 'transnatur', providerCode: null, description: entry.wording }), entry.wording)
        .toEqual({ kind: 'mapped', stage: entry.stage });
      expect(transnaturStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(transnaturStage('Agent’s terminal arrival')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'transnatur', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
