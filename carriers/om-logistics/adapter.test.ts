import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { hasDirectHandoffAdapter } from '../../core/catalog/handoff.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { OmLogisticsTracker, OM_ENDPOINT } from './adapter.js';
import { OM_GLYPHS } from './glyphs.js';
import { normalizeOmNumber, omChallenge, omJson, omSummary, parseOm } from './parser.js';
import { statusMap } from './status.js';

const NUMBER = '1234567890123';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
// The tracker's drawing: lines and dots over five letters, each around its own centre and off its font by a unit or so.
const drawn = (letter: string, x: number) => {
  let odd = 1;
  const path = OM_GLYPHS[letter]!.replace(/(-?\d+) (-?\d+)/g, (_, dx: string, dy: string) => {
    odd = -odd;
    return `${(x + Number(dx) + odd * 1.2).toFixed(1)} ${(24 + Number(dy) - odd * 0.9).toFixed(1)}`;
  });
  return `<path d="${path}" stroke="#111" fill="none" transform="rotate(${(x % 7) - 3}.5 ${x} 24)"/>`;
};
const encoded = (svg: string) => ({ image: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') });
const image = (text = 'A2B4C') => encoded(`<svg xmlns="http://www.w3.org/2000/svg"><path d="M5 16 Q80 -8 139 13" fill="none"/><circle cx="4" cy="9" r="1"/>${
  [...text].map((letter, index) => drawn(letter, 20 + index * 26)).join('')}<path d="M5 30 C40 24 100 16 145 23" fill="none"/></svg>`);

function mockFlow(values: unknown[], status = 200) {
  const calls: { url: URL; cookie: string | null; signal?: AbortSignal | null }[] = [];
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const index = calls.length;
    calls.push({ url: new URL(input instanceof Request ? input.url : String(input)), cookie: new Headers(init?.headers).get('cookie'), signal: init?.signal });
    return Object.defineProperty(new Response(JSON.stringify(values[index]), { status: index ? status : 200,
      headers: { 'content-type': 'application/json', ...(index === 0 ? { 'set-cookie': 'guest=fixture; Path=/; Secure; HttpOnly' } : {}) } }), 'url', { value: String(input) });
  });
  return { fetcher: fetcher as typeof fetch, calls };
}

describe('Om Logistics guest form', () => {
  it('reads positioned SVG glyphs, preserving case and numeric zero', () => {
    const letters = Object.keys(OM_GLYPHS);
    expect(letters).toHaveLength(32);
    for (let at = 0; at < letters.length; at += 1) {
      const code = Array.from({ length: 5 }, (_, index) => letters[(at + index * 7) % letters.length]).join('');
      expect(omChallenge(image(code))).toBe(code);
    }
    expect(() => omChallenge({ image: 'data:image/png;base64,invalid' })).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => omChallenge(image('2345'))).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => omChallenge(image('234567'))).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    // A letter of another font, and one written as text.
    for (const other of ['<path d="M1 1 L9 9 L1 9" transform="rotate(1 5 5)"/>', '<path d="M1 1 C9 9 1 9 2 2" transform="rotate(1 5 5)"/>', '<text x="5">A</text>']) {
      expect(() => omChallenge(encoded(`<svg>${['A', 'B', 'C', 'D'].map((letter, index) => drawn(letter, 20 + index * 26)).join('')}${other}</svg>`)))
        .toThrowError(expect.objectContaining({ kind: 'challenge' }));
    }
  });

  it('validates whole numeric identity without removing leading zeroes or internal separators', () => {
    expect(normalizeOmNumber(' 0012345678 ')).toBe('0012345678');
    for (const value of ['123', '12345678901234', '1234 5678', '12345678-0', 'ABC12345678']) {
      expect(() => normalizeOmNumber(value)).toThrowError(expect.objectContaining({ kind: 'invalid_input' }));
    }
    for (const row of [{ CNNO: '12345678' }, { CNNO: NUMBER, CNNNO: '00000000' }, {}]) {
      expect(() => omSummary({ error: false, cn_enquiry: [row] }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('keeps the five source scans, date precision and contradictory summary clock separate', () => {
    const result = parseOm(fixture.summary, fixture.history, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-01-04', service_name: 'SURFACE' });
    expect(result.events).toHaveLength(5);
    expect(result.events!.map(event => event.local_time)).toEqual(['2026-01-04', '2026-01-04T15:10:00', '2026-01-03T13:10:00', '2026-01-02T06:44:00', '2026-01-01']);
    expect(result.events!.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    expect(result.events!.every(event => !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/private-|CN_TRANSIT_STATUS|03:10:00/);
    expect(result.destination_country).toBeUndefined();
  });

  it('gives the promised day until the delivery', () => {
    const summary = structuredClone(fixture.summary), history = structuredClone(fixture.history);
    summary.cn_enquiry[0].EXPECTED_DELIVERY_DATE = '05-JAN-26';
    expect(parseOm(summary, history, NUMBER).expected_delivery).toBeNull();
    history.cn_enquiry_detail.shift();
    expect(parseOm(summary, history, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-05' });
    summary.cn_enquiry[0].EXPECTED_DELIVERY_DATE = 'As per schedule';
    expect(parseOm(summary, history, NUMBER).expected_delivery).toBeNull();
  });

  it('deduplicates dispatch rows with linear serialization work', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      SOURCE: 'Depot', DESTINATION: `Depot ${i}`, OUT_DATE: '01-JAN-2026', ARRIVAL_ENTRY: '02-JAN-2026',
    }));
    let calls = 0;
    const stringify = JSON.stringify;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value) => { calls++; return stringify(value); });
    try {
      const result = parseOm(fixture.summary, { error: false, cn_enquiry_detail: [...rows, ...rows] }, NUMBER);
      expect(result.events).toHaveLength(200);
      expect(calls).toBeLessThanOrEqual(400);
    } finally { spy.mockRestore(); }
  });

  it('rejects malformed dates, unfamiliar rows and empty histories without claiming not-found', () => {
    for (const out of ['31-FEB-2026', '01-JAN-2026 00:10AM', '01-JAN-2026 13:10PM', '01-JAN-2026 03:99PM', '01-JAN-1999']) {
      const history = structuredClone(fixture.history); history.cn_enquiry_detail[0].OUT_DATE = out;
      expect(() => parseOm(fixture.summary, history, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseOm(fixture.summary, { error: false, cn_enquiry_detail: [{}] }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOm(fixture.summary, { error: false, cn_enquiry_detail: [] }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => omSummary({ error: true }, NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => omJson('<html>Access Denied</html>')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => omJson('{"error":true,"message":"Incorrect Captcha verification code."}')).toThrowError(expect.objectContaining({ kind: 'challenge' }));
  });

  it('performs only the three official requests with a fresh guest session and whole query', async () => {
    const { fetcher, calls } = mockFlow([image(), fixture.summary, fixture.history]);
    const result = await new OmLogisticsTracker({ fetcher }).fetch(NUMBER);
    expect(result.events).toHaveLength(5);
    expect(calls.map(call => call.url.searchParams.get('type'))).toEqual(['captcha', 'enquiry', 'details']);
    expect(calls.every(call => call.url.origin + call.url.pathname === OM_ENDPOINT)).toBe(true);
    expect(calls[0]!.cookie).toBeNull();
    for (const call of calls.slice(1)) {
      expect(call.cookie).toBe('guest=fixture'); expect(call.url.searchParams.get('cn_no')).toBe(NUMBER);
      expect(call.url.searchParams.get('captcha_input')).toBe('A2B4C'); expect(call.signal).toBeInstanceOf(AbortSignal);
    }
    await new OmLogisticsTracker({ fetcher: mockFlow([image(), fixture.summary, fixture.history]).fetcher }).fetch(NUMBER);
  });

  it('never asks for unbound history after a wrong identity or an inconclusive empty result', async () => {
    for (const summary of [{ error: true }, { error: false, cn_enquiry: [{ CNNO: '9999999999999' }] }]) {
      const { fetcher, calls } = mockFlow([image(), summary]);
      await expect(new OmLogisticsTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
      expect(calls).toHaveLength(2);
    }
  });

  it('preserves verification, rate limits, network markers and cancellation without session diagnostics', async () => {
    const blocked = mockFlow([image(), { error: true, message: 'Incorrect or expired verification code. Please enter the new code.' }], 400);
    await expect(new OmLogisticsTracker({ fetcher: blocked.fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'verification_rejected' });
    const limited = mockFlow([image(), {}], 429);
    await expect(new OmLogisticsTracker({ fetcher: limited.fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    const controller = new AbortController(); controller.abort();
    const never = vi.fn(); await expect(new OmLogisticsTracker({ fetcher: never }).fetch(NUMBER, { signal: controller.signal })).rejects.toBeDefined();
    expect(never).not.toHaveBeenCalled();
    const failed = vi.fn(async () => { throw new TypeError('guest=fixture captcha_input=SECRET'); });
    try { await new OmLogisticsTracker({ fetcher: failed }).fetch(NUMBER); throw new Error('expected failure'); }
    catch (error) { expect(error).toMatchObject({ kind: 'transport' }); expect(JSON.stringify(error)).not.toMatch(/fixture|SECRET/); }
  });

  it('does not treat numeric dispatch fields as status codes', () => {
    expect(statusMap.stage('5', 'OUT FOR DELIVERY')).toBeUndefined();
    expect(statusMap.stage(null, 'OUT FOR DELIVERY')).toBe('out_for_delivery');
    expect(statusMap.stage(null, 'Delivered')).toBeUndefined();
  });

  it('allows only supported named handoff references without claiming shared numeric issuer shapes', () => {
    expect(hasDirectHandoffAdapter('om-logistics', NUMBER)).toBe(true);
    expect(hasDirectHandoffAdapter('om-logistics', '12345678')).toBe(true);
    expect(hasDirectHandoffAdapter('om-logistics', 'RR000000005IN')).toBe(false);
    expect(hasDirectHandoffAdapter('om-logistics', '12345678901234')).toBe(false);
    expect(detectCarrierMatch(NUMBER).carrier).not.toBe('om-logistics');
  });
});
