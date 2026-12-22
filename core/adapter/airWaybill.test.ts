import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { REGISTRY } from '../../generated/registry.js';
import { recognitionCandidates } from '../catalog/recognition.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../detection/index.js';
import { isValidAirWaybill } from '../detection/numericChecksums.js';
import { InvalidInputError, NotFoundError, SchemaError } from '../errors/index.js';
import { NOOP_RECORDER } from '../telemetry/index.js';
import { recognizesAirWaybills } from './airWaybill.js';
import { AdapterRegistry, type AdapterEnvironment } from './index.js';

interface CarrierFile { readonly id: string; readonly detection?: readonly { readonly pattern: string; readonly checksum?: string }[] }

const carriers = new URL('../../carriers/', import.meta.url);
/** Every airline whose rule asks for the waybill check digit, with the prefixes the rule takes. */
const AIRLINES = readdirSync(carriers).flatMap((folder) => {
  const file = new URL(`${folder}/carrier.json`, carriers);
  const { id, detection = [] } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as CarrierFile : { id: folder };
  return detection.filter(({ checksum }) => checksum === 'air-waybill')
    .flatMap(({ pattern }) => pattern.match(/\d{3}/g)!.map((prefix) => [id, prefix] as const));
});

const environment = (fetcher: typeof fetch): AdapterEnvironment =>
  ({ fetcher, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });

describe('an air waybill', () => {
  it('ends with its serial’s remainder by seven, whatever its prefix', () => {
    for (const number of ['95752555440', '07927914950', '23061044093', '99912345675']) expect(isValidAirWaybill(number), number).toBe(true);
    for (const number of ['95752555441', '9575255544', '957525554400', '957-52555440', '95752555447']) expect(isValidAirWaybill(number), number).toBe(false);
  });

  it('names one airline by its prefix', () => {
    const prefixes = AIRLINES.map(([, prefix]) => prefix);
    expect(prefixes.length).toBeGreaterThan(50);
    expect(prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index)).toEqual([]);
  });

  it.each(AIRLINES)('%s: %s is suggested, never decided, and only when the check digit passes', (carrier, prefix) => {
    const match = detectCarrierMatch(normalizeTrackingNumber(`${prefix}-48271635`));
    expect(match).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(match.candidates).toContain(carrier);
    // Air France KLM and Etihad are asked through a browser alone.
    const asked = (['http', 'browser'] as const).flatMap((phase) => recognitionCandidates(`${prefix}48271635`, { phase }));
    expect(asked.map((candidate) => candidate.carrier)).toContain(carrier);
    expect(detectCarrierMatch(`${prefix}48271636`).candidates ?? []).not.toContain(carrier);
  });
});

describe('recognition by an airline’s own lookup', () => {
  const adapter = (track: () => Promise<never>) => recognizesAirWaybills(() => ({ id: 'copa-airlines-cargo', steps: ['direct'], track }))(environment(fetch));

  it('asks about a whole waybill alone, with or without its dash', async () => {
    const track = vi.fn(async () => { throw new NotFoundError('copa-airlines-cargo'); });
    const { recognize } = adapter(track);
    await expect(recognize!('23048271635')).resolves.toEqual({ known: false });
    expect(track).toHaveBeenCalledOnce();
    await expect(recognize!('230-48271635')).resolves.toEqual({ known: false });
    expect(track).toHaveBeenCalledTimes(2);
    for (const number of ['23048271636', '230-48271636', '48271635', '2304827163']) await expect(recognize!(number)).resolves.toEqual({ known: false });
    expect(track).toHaveBeenCalledTimes(2);
  });

  it('reads a prefix the lookup refuses as unknown, and a failure as no answer', async () => {
    await expect(adapter(async () => { throw new InvalidInputError('copa-airlines-cargo', 'another airline'); }).recognize!('72948271635')).resolves.toEqual({ known: false });
    await expect(adapter(async () => { throw new SchemaError('copa-airlines-cargo', 'a changed page'); }).recognize!('23048271635')).rejects.toMatchObject({ kind: 'schema' });
  });

  it('sends no request for another airline’s waybill', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('no request expected'));
    const registry = new AdapterRegistry(REGISTRY, environment(fetcher));
    // LATAM's tracker holds the waybills of the group's other airlines too, so its rule alone keeps the rest away.
    for (const id of new Set(AIRLINES.map(([carrier]) => carrier).filter((carrier) => carrier !== 'latam-cargo'))) {
      const recognize = registry.for(id)?.recognize;
      if (recognize) await expect(recognize('99948271635'), id).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
