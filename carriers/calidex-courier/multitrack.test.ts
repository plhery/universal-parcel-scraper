import { expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import closed from './fixtures/closed.json' with { type: 'json' };
import missing from './fixtures/missing.json' with { type: 'json' };
import { isMultitrackNotFound, multitrackAdapter, type MultitrackTenant } from './multitrack.js';

// An invented firm and guide on the platform.
const TENANT: MultitrackTenant = { carrier: 'example-firm', provider: 'Example Firm', host: 'example.multitrack.trackingpremium.us' };
const NUMBER = 'QZXTPK9W7V4';
const found = () => {
  const body = structuredClone(closed) as unknown[];
  body[1] = [{ type: 'Guía', view: false, number: NUMBER }];
  return body;
};
const tracker = (fetcher: typeof fetch) => multitrackAdapter(TENANT)({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const once = (response: Response) => tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(response));

it('sends the Guía search the tracking page makes, as a browser, with the caller\'s signal', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(found()));
  const controller = new AbortController();
  await expect(tracker(fetcher).track({ number: NUMBER }, { signal: controller.signal })).resolves.toMatchObject({ last_status_text: 'Finalizado' });
  const [url, init] = fetcher.mock.calls[0]!;
  expect(String(url)).toBe(`https://${TENANT.host}/tracking/search?type=1&number=${NUMBER}&user=0&recibo=0&guia=0&consol=0`);
  expect(init?.headers).toMatchObject({
    Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', Referer: `https://${TENANT.host}/tracking/tracking`,
    'User-Agent': expect.stringMatching(/^Mozilla\/5\.0 \((?!compatible;)/),
  });
  expect(init?.signal).toBeInstanceOf(AbortSignal);
});

it('takes only the platform\'s empty reference with nothing beside it as not found', () => {
  expect(isMultitrackNotFound(missing)).toBe(true);
  const withRows = structuredClone(missing) as unknown[];
  withRows[0] = (closed as unknown[])[0];
  const withItems = structuredClone(missing) as unknown[];
  withItems[3] = [{ status: [] }];
  for (const reply of [withRows, withItems, [], (missing as unknown[]).slice(0, 5)]) expect(isMultitrackNotFound(reply)).toBe(false);
});

it('takes the empty reference under the search\'s Spanish or English name only, with nothing added to it', async () => {
  const labelled = (reference: Record<string, unknown>) => [[], [reference], 1, [], [], []];
  expect(isMultitrackNotFound(labelled({ type: 'Shipment', view: false, number: '' }))).toBe(true);
  for (const reference of [
    { type: 'Warehouse', view: false, number: '' }, { view: false, number: '' }, { type: 'shipment', view: false, number: '' },
    { type: 'Shipment', view: false, number: '', id: 1 }, { type: 'Shipment', view: true, number: '' },
  ]) {
    expect(isMultitrackNotFound(labelled(reference)), JSON.stringify(reference)).toBe(false);
    await expect(once(Response.json(labelled(reference))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
  }
});

it('reads the firewall\'s refusal and a block page as a challenge, and another page as a malformed reply, never as not found', async () => {
  const refusal = new Response('<html><head><title>406 Not Acceptable</title></head></html>', { status: 406, headers: { 'Content-Type': 'text/html' } });
  await expect(once(refusal).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
  const blocked = new Response('<html><head><title>Access Denied</title></head></html>', { headers: { 'Content-Type': 'text/html' } });
  await expect(once(blocked).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
  const page = new Response('<html><head><title>1Tracking | Trackingpremium</title></head></html>', { headers: { 'Content-Type': 'text/html' } });
  await expect(once(page).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
});

it('keeps a guide the reply lists without movements, or with a malformed one, out of not found', async () => {
  const listed = found();
  listed[0] = [];
  await expect(once(Response.json(listed)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
  const malformed = found();
  malformed[0] = [{ date: '2026-01-20 07:05:23', name: 'Finalizado' }];
  await expect(once(Response.json(malformed)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
});
