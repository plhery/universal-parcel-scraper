import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { IndeterminateError, InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { parseBruneiPostItem } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const found = read('outbound.json');
const missing = read('missing.json');
const SAMPLE = 'LF260010425BN';
// A synthetic code with a valid S10 check digit.
const SYNTHETIC = 'RR123456785BN';
// The token reply's shape, with a made-up token.
const TOKEN = { statusCode: 1, exception: null, userMessage: 'ok', result: { Token: 'synthetic-token-0123456789abcdef', ExpiredOn: '2026-02-09 23:59:59' } };

function carrier(...replies: Array<{ body: unknown; status?: number }>) {
  const fetcher = vi.fn<typeof fetch>();
  for (const reply of replies) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } }));
  }
  return { fetcher, brunei: adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null }) };
}

describe('Brunei Post item history', () => {
  it('reads the events newest first with their wall clocks, and the people the reply names', () => {
    const result = parseBruneiPostItem(found, SAMPLE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update_local: '2026-02-09T13:54:00' });
    expect(result.events).toHaveLength(7);
    expect(result.events?.[0]).toMatchObject({ location: 'MY4000', stage: 'delivered' });
    expect(result.events?.at(-1)).toMatchObject({ description: 'Accepted from sender', local_time: '2026-01-31T08:34:11', location: 'Sengkurong', stage: 'accepted' });
    expect(result).toMatchObject({ sender_name: 'Sender Placeholder', receiver_name: 'Recipient Placeholder',
      receiver_address: 'Recipient Address Placeholder', signed_by: 'Recipient Placeholder', destination_country: 'MY' });
    expect(viewerText(result)).not.toMatch(/Recipient/);
    expect(JSON.stringify(result)).not.toMatch(/Sender Address/);
    // Nobody has taken an item that is still on its way.
    const reply = structuredClone(found) as { result: { Events: unknown[]; Destination: unknown } };
    reply.result.Events = reply.result.Events.slice(0, 2);
    reply.result.Destination = 7;
    const early = parseBruneiPostItem(reply, SAMPLE);
    for (const field of ['signed_by', 'destination_country']) expect(early).not.toHaveProperty(field);
  });

  it('tells an unknown item, a refused token and another item apart', () => {
    expect(() => parseBruneiPostItem(missing, SYNTHETIC)).toThrow(NotFoundError);
    expect(() => parseBruneiPostItem({ statusCode: 0, exception: 'INVALID_TOKEN', userMessage: 'Invalid token', result: 0 }, SYNTHETIC)).toThrow(IndeterminateError);
    expect(() => parseBruneiPostItem(found, SYNTHETIC)).toThrow(/another item/);
    expect(() => parseBruneiPostItem({ statusCode: 1, result: null }, SYNTHETIC)).toThrow(/without an item/);
  });

  it('logs in as the page does, then asks for the item with the day\'s token', async () => {
    const { fetcher, brunei } = carrier({ body: TOKEN }, { body: found });
    await expect(brunei.track({ number: ` ${SAMPLE.toLowerCase()} ` })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [login, item] = fetcher.mock.calls as [Parameters<typeof fetch>, Parameters<typeof fetch>];
    expect(String(login[0])).toBe('https://bn.postglobal.online/Api/api/token/create');
    expect(login[1]?.method).toBe('POST');
    expect(String(item[0])).toBe(`https://bn.postglobal.online/Api/api/item/getItemStatus?ItemCode=${SAMPLE}`);
    expect(new Headers(item[1]?.headers).get('token')).toBe('synthetic-token-0123456789abcdef');
  });

  it('keeps the token out of a refusal and rejects what is not an S10 code before asking', async () => {
    const refused = carrier({ body: TOKEN }, { body: { statusCode: 0, exception: 'INVALID_TOKEN', userMessage: 'Invalid token', result: 0 }, status: 401 });
    await expect(refused.brunei.track({ number: SYNTHETIC })).rejects.toThrow(IndeterminateError);
    const unasked = carrier();
    await expect(unasked.brunei.track({ number: '1Z999AA10123456784' })).rejects.toThrow(InvalidInputError);
    expect(unasked.fetcher).not.toHaveBeenCalled();
  });

  it('is asked about the items Brunei issues', async () => {
    expect(recognitionAskedCarriers(SYNTHETIC)).toContain('brunei-post');
    expect(recognitionAskedCarriers('RR123456785CN')).not.toContain('brunei-post');
    await expect(carrier({ body: TOKEN }, { body: found }).brunei.recognize!(SAMPLE)).resolves.toMatchObject({ known: true });
    await expect(carrier({ body: TOKEN }, { body: missing }).brunei.recognize!(SYNTHETIC)).resolves.toEqual({ known: false });
  });

  it('maps every recorded wording', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'brunei-post', description: entry.wording }), entry.wording).toMatchObject({ stage: entry.stage });
    }
  });
});
